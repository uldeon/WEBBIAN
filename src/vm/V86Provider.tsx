import {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useRef,
    useState,
    type ReactNode,
} from "react";
import { installPointerInput } from "./pointerInput";
import { prefetchDiskChunks, type DiskPrefetch } from "./diskPrefetch";
import {
    applyDiskState,
    clearSession,
    collectDiskBuffers,
    diskWriteCount,
    DISK_REVISION,
    encodeDiskState,
    loadDiskSnapshot,
    requestPersistence,
    saveDiskSnapshot,
    SNAPSHOT_VERSION,
    wipeStorage,
    type DiskBuffer,
    type DiskSnapshot,
} from "./persistence";
import { DISK_CHUNK_BYTES, DISK_URL } from "../generated/diskRevision";
import { installCommands, parseHostCommands } from "./commands";
import { clearMachineSettings, readMachineSettings, saveDisk, saveRam } from "./settings";
import type { V86Instance } from "./v86";

export type BootPhase = "booting" | "kernel" | "root" | "desktop" | "ready" | "error";

interface VMContextValue {
    vm: V86Instance | null;
    phase: BootPhase;
    progress: number;
    error: string | null;
    serial: string;
    guiReady: boolean;
    screenLive: boolean;
    subscribeSerial: (listener: (chunk: string) => void) => () => void;
    getSerial: () => string;
    sendSerial: (data: string) => void;
    runCommand: (command: string) => void;
    attachScreen: (element: HTMLElement | null) => void;
    restart: () => void;
    /** Wipe the saved session and reload from the pristine disk image. */
    resetSession: () => void;
    /** A saved session was found and is being put back into the machine. */
    restoring: boolean;
}

/** How often the guest's disk writes are mirrored into IndexedDB. */
const AUTOSAVE_INTERVAL_MS = 20_000;
/**
 * A snapshot is the guest's whole dirty block set, which a busy apt run inflates
 * to well over a hundred megabytes (the ext4 journal is rewritten constantly).
 * Writing that every 20 seconds is needless disk churn, so large sessions are
 * checkpointed more slowly.
 */
const AUTOSAVE_SLOW_INTERVAL_MS = 120_000;
const AUTOSAVE_LARGE_BYTES = 32 * 1024 * 1024;

const VMContext = createContext<VMContextValue | null>(null);

const SERIAL_LIMIT = 260_000;
const BOOT_TIMEOUT_MS = 300_000;
/** Fires if the shell prompt never shows up after the root filesystem mounts. */
const SHELL_FALLBACK_MS = 26_000;
const SHELL_SETTLE_MS = 2_500;
/** Reveal the X window even if our pixel probe never sees a painted frame. */
const SCREEN_FALLBACK_MS = 120_000;
const SCREEN_SETTLE_MS = 900;

/** Strips the ANSI escapes bash emits around its prompt. */
const ANSI_PATTERN = /\u001b\[[0-9;?]*[a-zA-Z]/g;

/**
 * v86 keeps its canvas hidden while the guest is in VGA text mode and reveals it the
 * moment the guest switches to a graphical mode, which is when Xorg takes over the
 * framebuffer. Colour, not brightness, is the signal that the *desktop* painted: the
 * text console and Xorg's startup log are white on black and would otherwise count.
 */
function canvasHasGraphics(canvas: HTMLCanvasElement): boolean {
    if (canvas.style.display !== "block") return false;
    if (canvas.width < 64 || canvas.height < 64) return false;
    let context: CanvasRenderingContext2D | null = null;
    try {
        context = canvas.getContext("2d");
    } catch {
        return false;
    }
    if (!context) return false;
    try {
        const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
        // The VGA text console and Xorg's startup messages are white on black, so
        // "any lit pixel" would call the machine ready minutes before the desktop
        // exists. Colour is the honest signal: the LXDE wallpaper is the first
        // thing that paints it.
        let coloured = 0;
        for (let i = 0; i < data.length; i += 4 * 37) {
            const red = data[i];
            const green = data[i + 1];
            const blue = data[i + 2];
            if (Math.max(red, green, blue) - Math.min(red, green, blue) > 40) {
                coloured += 1;
                if (coloured > 20) return true;
            }
        }
    } catch {
        return false;
    }
    return false;
}

export function V86Provider({ children }: { children: ReactNode }) {
    const [phase, setPhase] = useState<BootPhase>("booting");
    const [progress, setProgress] = useState(4);
    const [error, setError] = useState<string | null>(null);
    const [serial, setSerial] = useState("");
    const [guiReady, setGuiReady] = useState(false);
    const [screenLive, setScreenLive] = useState(false);
    const [restoring, setRestoring] = useState(false);

    const vmRef = useRef<V86Instance | null>(null);
    const hiddenHostRef = useRef<HTMLDivElement>(null);
    const screenRef = useRef<HTMLDivElement | null>(null);
    const screenTargetRef = useRef<HTMLElement | null>(null);
    const serialRef = useRef("");
    const pendingRef = useRef("");
    const flushTimerRef = useRef<number | null>(null);
    const serialListeners = useRef(new Set<(chunk: string) => void>());
    const decoderRef = useRef<TextDecoder | null>(null);
    const startedRef = useRef(false);
    const readyTimeoutRef = useRef<number | null>(null);
    const guiFallbackRef = useRef<number | null>(null);
    const guiSettleRef = useRef<number | null>(null);
    const screenWatchRef = useRef<number | null>(null);
    const screenSettleRef = useRef<number | null>(null);
    const pointerCleanupRef = useRef<(() => void) | null>(null);
    /** The disk prefetch running alongside the boot, if any. */
    const prefetchRef = useRef<DiskPrefetch | null>(null);
    const disposedRef = useRef(false);
    /** Resolves with the snapshot to restore, or null to boot from the image. */
    const sessionPromiseRef = useRef<Promise<DiskSnapshot | null>>(Promise.resolve(null));
    const diskBuffersRef = useRef<DiskBuffer[] | null>(null);
    const diskHashRef = useRef<string | null>(null);
    const savedWritesRef = useRef(-1);
    const savingRef = useRef(false);
    /** Runs commands the in-guest `webbian` helper prints on ttyS0. */
    const hostCommandRef = useRef<(verb: string, value: number | null) => void>(() => {});
    /** Serial text that has arrived since the last complete line. */
    const hostScanRef = useRef("");

    const noteProgress = useCallback((value: number) => {
        setProgress((current) => Math.max(current, Math.min(100, value)));
    }, []);

    /**
     * Scale the guest framebuffer to the viewport, keeping the display's aspect
     * ratio. Re-read the canvas dimensions so a guest mode switch still fits.
     */
    const fitScreen = useCallback(() => {
        const canvas = screenRef.current?.querySelector("canvas");
        const host = screenTargetRef.current;
        if (!canvas || !host) return;
        const width = canvas.width || 1024;
        const height = canvas.height || 768;
        // The host is fixed to the viewport; window metrics stay correct even while
        // the layout around it is still settling.
        const scale = Math.min(window.innerWidth / width, window.innerHeight / height);
        canvas.style.width = `${Math.max(1, Math.floor(width * scale))}px`;
        canvas.style.height = `${Math.max(1, Math.floor(height * scale))}px`;
    }, []);

    // Once the desktop is up the machine only reads what the user touches; the
    // rest of the image is fetched on demand instead of being pulled up front.
    useEffect(() => {
        if (screenLive) prefetchRef.current?.cancel();
    }, [screenLive]);

    const markGuiReady = useCallback(() => {
        setError(null);
        if (guiFallbackRef.current !== null) {
            window.clearTimeout(guiFallbackRef.current);
            guiFallbackRef.current = null;
        }
        if (guiSettleRef.current !== null) return;
        // The shell prompt can land a frame or two before the line is readable, so hold
        // the boot screen briefly, then hand over to an interactive desktop.
        guiSettleRef.current = window.setTimeout(() => {
            guiSettleRef.current = null;
            setGuiReady(true);
            setPhase("ready");
            setProgress(94);
        }, SHELL_SETTLE_MS);
    }, []);

    /**
     * Xorg takes a long time to light up inside emulation: it only touches the VGA
     * framebuffer well after `WEBIAN_GUI_READY`. Probe the canvas for real colour
     * instead of guessing with a timer, so the Display window never shows a black
     * rectangle while claiming to be live.
     */
    const watchScreen = useCallback(() => {
        if (screenWatchRef.current !== null || screenSettleRef.current !== null) return;
        const startedAt = Date.now();
        const reveal = () => {
            screenWatchRef.current = null;
            if (screenSettleRef.current !== null) return;
            screenSettleRef.current = window.setTimeout(() => {
                screenSettleRef.current = null;
                setScreenLive(true);
                setProgress(100);
            }, SCREEN_SETTLE_MS);
        };
        const tick = () => {
            const canvas = screenRef.current?.querySelector("canvas");
            const painted = canvas ? canvasHasGraphics(canvas) : false;
            fitScreen();
            if (painted || Date.now() - startedAt > SCREEN_FALLBACK_MS) {
                reveal();
                return;
            }
            screenWatchRef.current = window.setTimeout(tick, 600);
        };
        screenWatchRef.current = window.setTimeout(tick, 600);
    }, [fitScreen]);

    const inspectSerial = useCallback(
        (full: string) => {
            if (full.includes("Linux version")) {
                setPhase((current) => (current === "booting" ? "kernel" : current));
                noteProgress(28);
            }
            if (full.includes("Run /init as init process")) {
                setPhase((current) =>
                    current === "booting" || current === "kernel" ? "root" : current,
                );
                noteProgress(48);
            }
            if (full.includes("WEBBIAN_BOOT_READY")) {
                setError(null);
                setPhase((current) =>
                    current === "booting" || current === "kernel" || current === "root" || current === "error"
                        ? "desktop"
                        : current,
                );
                noteProgress(76);
                if (guiFallbackRef.current === null) {
                    guiFallbackRef.current = window.setTimeout(markGuiReady, SHELL_FALLBACK_MS);
                }
            }
            if (full.includes("Debian GNU/Linux 12 webbian")) {
                noteProgress(86);
            }
            // The login prompt arrives once bash is genuinely accepting input; that is the
            // moment the desktop becomes usable, long before Xorg has drawn anything.
            const plainTail = full.slice(-4000).replace(ANSI_PATTERN, "");
            if (/root@webbian:[^\n]*#/.test(plainTail)) {
                noteProgress(90);
                markGuiReady();
                // Watch from here too, so a missing GUI marker cannot strand the boot screen.
                watchScreen();
            }
            if (full.includes("WEBIAN_GUI_READY")) {
                noteProgress(97);
                watchScreen();
            }
        },
        [markGuiReady, noteProgress, watchScreen],
    );

    const flushSerial = useCallback(() => {
        flushTimerRef.current = null;
        const chunk = pendingRef.current;
        pendingRef.current = "";
        if (!chunk) return;
        for (const listener of serialListeners.current) listener(chunk);
        setSerial(serialRef.current);
        inspectSerial(serialRef.current);
    }, [inspectSerial]);

    const queueSerial = useCallback(
        (text: string) => {
            if (!text) return;
            // The in-guest `webbian` helper asks the page to control the machine.
            // v86 delivers the serial console a byte at a time, so a command line
            // only forms in a buffer: parse complete lines and keep the remainder.
            hostScanRef.current += text;
            const newline = hostScanRef.current.lastIndexOf("\n");
            if (newline !== -1) {
                const complete = hostScanRef.current.slice(0, newline + 1);
                hostScanRef.current = hostScanRef.current.slice(newline + 1);
                for (const command of parseHostCommands(complete)) {
                    hostCommandRef.current(command.verb, command.value);
                }
            }
            if (hostScanRef.current.length > 4096) {
                hostScanRef.current = hostScanRef.current.slice(-512);
            }
            serialRef.current += text;
            pendingRef.current += text;
            if (serialRef.current.length > SERIAL_LIMIT) {
                serialRef.current = serialRef.current.slice(-SERIAL_LIMIT);
            }
            if (flushTimerRef.current === null) {
                flushTimerRef.current = window.setTimeout(flushSerial, 50);
            }
        },
        [flushSerial],
    );

    useEffect(() => {
        if (startedRef.current) return;
        startedRef.current = true;
        disposedRef.current = false;
        void requestPersistence();

        // Sizing comes from localStorage (and ?ram= / ?disk=), and the console
        // commands are installed before the machine exists so they always work.
        const settings = readMachineSettings();
        installCommands({ reload: () => window.location.reload() });
        hostCommandRef.current = (verb, value) => {
            if (verb === "reset") {
                void clearSession().finally(() => window.location.reload());
                return;
            }
            if (verb === "clear" || verb === "wipe") {
                void wipeStorage().finally(() => {
                    clearMachineSettings();
                    window.location.reload();
                });
                return;
            }
            if (verb === "ram" || verb === "memory") {
                if (value !== null) saveRam(value);
                window.location.reload();
                return;
            }
            if (verb === "disk" || verb === "hda") {
                if (value !== null) saveDisk(value);
                window.location.reload();
            }
        };

        // Read the saved session before the machine is built: the snapshot has to be
        // in the disk cache before the guest reads its first block.
        diskHashRef.current = DISK_REVISION;
        sessionPromiseRef.current = loadDiskSnapshot()
            .then((snapshot) => {
                if (!snapshot || snapshot.version !== SNAPSHOT_VERSION) return null;
                if (snapshot.diskId !== DISK_REVISION) {
                    console.info(
                        "[webbian] the saved session belongs to another disk image; ignoring it",
                    );
                    return null;
                }
                setRestoring(true);
                return snapshot;
            })
            .catch((err) => {
                console.warn("[webbian] the saved session could not be read", err);
                return null;
            });

        const host = hiddenHostRef.current;
        const V86 = window.V86;
        if (!host || !V86) {
            setError("The v86 emulator could not be loaded. Check /v86/libv86.js.");
            setPhase("error");
            return;
        }

        const screen = document.createElement("div");
        screen.id = "screen_container";
        screen.className = "v86-screen-container";
        screen.tabIndex = 0;
        screen.setAttribute("aria-label", "Debian X11 screen");
        const textLayer = document.createElement("div");
        textLayer.className = "v86-text-layer";
        const canvas = document.createElement("canvas");
        screen.append(textLayer, canvas);
        host.appendChild(screen);
        screenRef.current = screen;
        window.requestAnimationFrame(fitScreen);

        if (screenTargetRef.current) {
            screenTargetRef.current.appendChild(screen);
        }

        // Pull the image ahead of the guest: v86 reads one 4 MiB chunk at a time,
        // and each is a round trip to the release asset (see diskPrefetch.ts).
        const prefetch = prefetchDiskChunks();
        prefetchRef.current = prefetch;

        try {
            decoderRef.current = new TextDecoder("utf-8");
            const vm = new V86({
                wasm_path: "/v86/v86.wasm",
                bios: { url: "/v86/seabios.bin" },
                vga_bios: { url: "/v86/vgabios.bin" },
                memory_size: settings.ramMib * 1024 * 1024,
                vga_memory_size: 16 * 1024 * 1024,
                screen_container: screen,
                bzimage: { url: "/boot/vmlinuz" },
                initrd: { url: "/boot/initrd" },
                // psmouse.proto=imps keeps the pointer on the plain relative PS/2
                // protocol. With VMMouse the kernel exposes an absolute device that X
                // classifies as a touchscreen, and a browser cannot drive that.
                cmdline:
                    "console=tty0 console=ttyS0,115200 root=/dev/sda rw rootfstype=ext4 rootwait net.ifnames=0 mitigations=off tsc=reliable random.trust_cpu=on nowatchdog psmouse.proto=imps",
                hda: {
                    // The revision in the path is what keeps a rebuilt image from
                    // being stitched together out of stale browser-cached chunks.
                    url: DISK_URL,
                    // Anything past the shipped image is zero-filled by the server
                    // and grown into the filesystem at boot (see rcS).
                    size: settings.diskMib * 1024 * 1024,
                    async: true,
                    use_parts: true,
                    fixed_chunk_size: DISK_CHUNK_BYTES,
                },
                net_device: {
                    type: "virtio",
                    relay_url: "fetch",
                    cors_proxy: "/api/net?url=",
                },
                // The machine is started from the `emulator-ready` handler, once the
                // saved session (if any) has been applied to the emulated disk.
                autostart: false,
                disable_speaker: true,
            });
            vmRef.current = vm;

            // The stock mouse adapter needs Pointer Lock for relative motion and
            // eats mousedown's focus transfer. Drive the PS/2 mouse ourselves.
            try {
                vm.mouse_set_enabled?.(false);
            } catch {
                // Older builds may not expose the toggle; input still works.
            }
            pointerCleanupRef.current = installPointerInput({
                bus: { send: (channel, args) => vm.bus.send(channel, args) },
                isOverScreen: (event) => {
                    const screenElement = screenRef.current;
                    const target = event.target;
                    return Boolean(
                        screenElement && target instanceof Node && screenElement.contains(target),
                    );
                },
                scale: () => {
                    const canvas = screenRef.current?.querySelector("canvas");
                    const rect = canvas?.getBoundingClientRect();
                    if (!canvas || !rect?.width || !rect.height) return 1;
                    return canvas.width / rect.width;
                },
            });

            (window as unknown as { __webbian: unknown }).__webbian = {
                vm,
                getSerial: () => serialRef.current,
            };
            console.info("[webbian] v86 constructed");

            vm.add_listener("emulator-ready", () => {
                console.info("[webbian] emulator ready");
                // The adapter is created during construction; disable it again in
                // case the emulator rebuilt it while starting up.
                try {
                    vm.mouse_set_enabled?.(false);
                } catch {
                    // Not fatal: our listener still owns the mouse packets.
                }
                const disks = collectDiskBuffers(vm);
                diskBuffersRef.current = disks.length ? disks : null;
                void sessionPromiseRef.current.then((session) => {
                    if (disposedRef.current) return;
                    if (session && disks.length) {
                        try {
                            const applied = applyDiskState(disks, session.data);
                            console.info(
                                `[webbian] restored ${applied} disk blocks saved ${new Date(session.savedAt).toISOString()}`,
                            );
                        } catch (err) {
                            console.warn("[webbian] the saved session could not be applied", err);
                        }
                    }
                    savedWritesRef.current = diskWriteCount(disks);
                    setRestoring(false);
                    try {
                        void vm.run();
                    } catch (err) {
                        setError(
                            err instanceof Error ? err.message : "The machine could not be started.",
                        );
                        setPhase("error");
                    }
                    noteProgress(16);
                });
            });

            vm.add_listener("download-error", (event: unknown) => {
                console.error("[webbian] download error", event);
                setError(`A boot asset could not be downloaded: ${JSON.stringify(event)}`);
                setPhase("error");
            });

            vm.add_listener("serial0-output-byte", (byte: number) => {
                const decoder = decoderRef.current;
                if (!decoder) return;
                queueSerial(decoder.decode(Uint8Array.of(byte), { stream: true }));
            });

            vm.add_listener("emulator-stopped", () => {
                console.info("[webbian] emulator stopped");
                if (readyTimeoutRef.current !== null) {
                    window.clearTimeout(readyTimeoutRef.current);
                    readyTimeoutRef.current = null;
                }
                if (!serialRef.current.includes("WEBBIAN_BOOT_READY")) {
                    setError("The virtual machine stopped before Debian finished booting.");
                    setPhase("error");
                }
            });

            readyTimeoutRef.current = window.setTimeout(() => {
                if (!serialRef.current.includes("WEBBIAN_BOOT_READY")) {
                    setError(
                        "Debian did not finish booting. The disk or kernel assets may be missing.",
                    );
                    setPhase("error");
                }
            }, BOOT_TIMEOUT_MS);
        } catch (err) {
            setError(err instanceof Error ? err.message : "The emulator could not start.");
            setPhase("error");
        }

        return () => {
            console.info("[webbian] provider cleanup, destroying vm");
            disposedRef.current = true;
            prefetch.cancel();
            prefetchRef.current = null;
            if (flushTimerRef.current !== null) window.clearTimeout(flushTimerRef.current);
            if (readyTimeoutRef.current !== null) window.clearTimeout(readyTimeoutRef.current);
            if (guiFallbackRef.current !== null) window.clearTimeout(guiFallbackRef.current);
            if (guiSettleRef.current !== null) window.clearTimeout(guiSettleRef.current);
            if (screenWatchRef.current !== null) window.clearTimeout(screenWatchRef.current);
            if (screenSettleRef.current !== null) window.clearTimeout(screenSettleRef.current);
            pointerCleanupRef.current?.();
            pointerCleanupRef.current = null;
            const vm = vmRef.current;
            vmRef.current = null;
            if (vm) {
                try {
                    void vm.destroy();
                } catch {
                    // The page is going away; there is nothing useful to recover here.
                }
            }
        };
    }, [fitScreen, noteProgress, queueSerial]);

    /**
     * Mirror the guest's disk writes into IndexedDB. v86 keeps them in memory
     * only, so without this a reload would throw away every installed package and
     * every file written inside the machine. Snapshots are skipped when the guest
     * has not written anything new.
     */
    useEffect(() => {
        let stopped = false;
        let timer = 0;

        /** Checkpoints the guest's writes; resolves with the payload size, or 0. */
        const snapshot = async (): Promise<number> => {
            const vm = vmRef.current;
            if (!vm || savingRef.current) return 0;
            const disks = diskBuffersRef.current ?? collectDiskBuffers(vm);
            if (!disks.length) return 0;
            diskBuffersRef.current = disks;
            const writes = diskWriteCount(disks);
            if (writes === savedWritesRef.current) return 0;
            savingRef.current = true;
            try {
                const { data, blocks } = encodeDiskState(disks);
                const saved = await saveDiskSnapshot({
                    version: SNAPSHOT_VERSION,
                    diskId: diskHashRef.current ?? "",
                    savedAt: Date.now(),
                    blocks,
                    data,
                });
                if (!saved) return 0;
                savedWritesRef.current = writes;
                console.info(
                    `[webbian] session saved: ${blocks} blocks (${(data.byteLength / 1024 / 1024).toFixed(1)} MiB)`,
                );
                return data.byteLength;
            } catch (err) {
                console.warn("[webbian] the session could not be encoded", err);
                return 0;
            } finally {
                savingRef.current = false;
            }
        };

        const loop = async () => {
            const payload = await snapshot();
            if (stopped) return;
            timer = window.setTimeout(
                () => void loop(),
                payload > AUTOSAVE_LARGE_BYTES
                    ? AUTOSAVE_SLOW_INTERVAL_MS
                    : AUTOSAVE_INTERVAL_MS,
            );
        };

        const saveWhenHidden = () => {
            if (document.visibilityState === "hidden") void snapshot();
        };

        timer = window.setTimeout(() => void loop(), AUTOSAVE_INTERVAL_MS);
        document.addEventListener("visibilitychange", saveWhenHidden);
        window.addEventListener("pagehide", saveWhenHidden);
        return () => {
            stopped = true;
            window.clearTimeout(timer);
            document.removeEventListener("visibilitychange", saveWhenHidden);
            window.removeEventListener("pagehide", saveWhenHidden);
        };
    }, []);

    useEffect(() => {
        const onResize = () => fitScreen();
        window.addEventListener("resize", onResize);
        return () => window.removeEventListener("resize", onResize);
    }, [fitScreen]);

    useEffect(() => {
        if (!serial.includes("WEBBIAN_BOOT_READY")) return;
        if (guiReady) return;
        if (guiFallbackRef.current !== null) return;
        guiFallbackRef.current = window.setTimeout(markGuiReady, SHELL_FALLBACK_MS);
    }, [guiReady, markGuiReady, serial]);

    const subscribeSerial = useCallback((listener: (chunk: string) => void) => {
        serialListeners.current.add(listener);
        return () => {
            serialListeners.current.delete(listener);
        };
    }, []);

    const getSerial = useCallback(() => serialRef.current, []);

    const sendSerial = useCallback((data: string) => {
        if (!data) return;
        try {
            vmRef.current?.serial0_send(data);
        } catch {
            // The VM may be shutting down; drop the keystroke.
        }
    }, []);

    const runCommand = useCallback(
        (command: string) => {
            sendSerial(command.trimEnd() + "\n");
        },
        [sendSerial],
    );

    const attachScreen = useCallback(
        (element: HTMLElement | null) => {
            screenTargetRef.current = element;
            const screenElement = screenRef.current;
            if (!screenElement) return;
            const destination = element ?? hiddenHostRef.current;
            if (destination && screenElement.parentElement !== destination) {
                destination.appendChild(screenElement);
            }
            window.requestAnimationFrame(fitScreen);
        },
        [fitScreen],
    );

    const restart = useCallback(() => {
        window.location.reload();
    }, []);

    const resetSession = useCallback(() => {
        void clearSession().finally(() => {
            window.location.reload();
        });
    }, []);

    return (
        <VMContext.Provider
            value={{
                vm: vmRef.current,
                phase,
                progress,
                error,
                serial,
                guiReady,
                screenLive,
                subscribeSerial,
                getSerial,
                sendSerial,
                runCommand,
                attachScreen,
                restart,
                resetSession,
                restoring,
            }}
        >
            {children}
            <div ref={hiddenHostRef} className="v86-hidden-host" aria-hidden="true" />
        </VMContext.Provider>
    );
}

export function useVM() {
    const context = useContext(VMContext);
    if (!context) throw new Error("useVM must be used inside V86Provider");
    return context;
}
