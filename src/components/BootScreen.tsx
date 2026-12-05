import { useMemo } from "react";
import { CircleCheck, Cpu, LoaderCircle, TriangleAlert } from "lucide-react";
import type { BootPhase } from "../vm/V86Provider";
import { WebianMark } from "./WebianMark";

interface BootScreenProps {
    phase: BootPhase;
    progress: number;
    serial: string;
    error: string | null;
    visible: boolean;
    /** A saved session was found and is being put back into the disk. */
    restoring: boolean;
    onRestart: () => void;
    onReset: () => void;
}

const STEPS = [
    { at: 10, label: "v86 WASM core" },
    { at: 28, label: "Linux 6.1 kernel" },
    { at: 48, label: "ext4 root disk" },
    { at: 76, label: "init + serial" },
    { at: 100, label: "Xorg + LXDE" },
];

function cleanLog(serial: string) {
    return serial
        .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
        .replace(/\r/g, "")
        .split("\n")
        .filter((line) => line.trim())
        .slice(-14);
}

export function BootScreen({
    phase,
    progress,
    serial,
    error,
    visible,
    restoring,
    onRestart,
    onReset,
}: BootScreenProps) {
    const lines = useMemo(() => cleanLog(serial), [serial]);
    const hasError = phase === "error" || Boolean(error);

    return (
        <div className={`boot-screen${visible ? "" : " is-complete"}`} aria-hidden={!visible}>
            <div className="boot-grid" />
            <div className="boot-aurora boot-aurora-one" />
            <div className="boot-aurora boot-aurora-two" />

            <div className="boot-layout">
                <section className="boot-hero">
                    <div className="boot-topline">
                        <span className="boot-brand"><WebianMark size={30} /> webbian</span>
                        <span className="boot-chip">x86 / WASM</span>
                    </div>

                    <div className="boot-title-wrap">
                        <span className="boot-kicker">A REAL LINUX MACHINE, IN A TAB</span>
                        <h1>
                            Debian
                            <br />
                            <em>in the browser.</em>
                        </h1>
                        <p>
                            Bash, apt and an X11 desktop on an emulated 32-bit PC. No remote
                            container. No virtual machine server. Just WebAssembly.
                        </p>
                    </div>

                    <div className="boot-progress-block">
                        <div className="boot-progress-head">
                            <span>
                                {hasError ? (
                                    <TriangleAlert size={13} />
                                ) : progress >= 100 ? (
                                    <CircleCheck size={13} />
                                ) : (
                                    <LoaderCircle size={13} className="spin" />
                                )}
                                {hasError
                                    ? "Boot failed"
                                    : restoring
                                      ? "Restoring your saved session"
                                      : progress >= 100
                                        ? "Machine ready"
                                        : "Bringing Debian online"}
                            </span>
                            <strong>{Math.round(progress)}%</strong>
                        </div>
                        <div className="boot-progress-track">
                            <span style={{ width: `${Math.max(4, progress)}%` }} />
                        </div>
                        <div className="boot-steps">
                            {STEPS.map((step) => (
                                <span
                                    key={step.label}
                                    className={progress >= step.at ? "is-done" : ""}
                                >
                                    <i />
                                    {step.label}
                                </span>
                            ))}
                        </div>
                    </div>

                    {hasError ? (
                        <div className="boot-error">
                            <strong>The machine did not finish starting.</strong>
                            <p>{error ?? "Unknown boot failure."}</p>
                            <div className="boot-error-actions">
                                <button type="button" onClick={onRestart}>
                                    Restart session
                                </button>
                                <button
                                    type="button"
                                    onClick={onReset}
                                    style={{
                                        background: "transparent",
                                        border: "1px solid rgba(148, 163, 184, 0.4)",
                                        color: "inherit",
                                    }}
                                >
                                    Start fresh (erase saved session)
                                </button>
                            </div>
                        </div>
                    ) : (
                        <p className="boot-footnote" aria-live="polite">
                            <Cpu size={12} />
                            {restoring
                                ? "Installed packages and files from your last session are being restored. They are stored in this browser's IndexedDB."
                                : "First boot streams the disk in 4 MB chunks, in parallel. The image stays cached in your browser, and everything you install is saved locally."}
                        </p>
                    )}
                </section>

                <section className="boot-transcript" aria-label="Boot transcript">
                    <div className="transcript-chrome">
                        <span className="transcript-dots"><i /><i /><i /></span>
                        <span>serial0 · ttyS0</span>
                        <span className="transcript-live"><i /> LIVE</span>
                    </div>
                    <div className="transcript-body">
                        {lines.length ? (
                            lines.map((line, index) => (
                                <div className="transcript-line" key={`${line}-${index}`}>
                                    <span>{line}</span>
                                </div>
                            ))
                        ) : (
                            <div className="transcript-line is-muted">
                                Waiting for the kernel to say hello…
                            </div>
                        )}
                        <span className="transcript-cursor" />
                    </div>
                    <div className="transcript-footer">
                        <span>v86 · wasm32</span>
                        <span>115200 baud</span>
                    </div>
                </section>
            </div>
        </div>
    );
}
