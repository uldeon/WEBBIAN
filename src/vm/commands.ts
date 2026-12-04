/**
 * Machine commands.
 *
 * There is no browser UI by design, so the machine is controlled from the page
 * console (or the URL) with `webbian.*`, and from inside Debian with the
 * `/usr/local/bin/webbian` helper, which writes a token to the serial console
 * that this module picks up. Both paths end up in the same functions.
 */

import {
    clearSession,
    DISK_REVISION,
    loadDiskSnapshot,
    SNAPSHOT_VERSION,
    wipeStorage,
} from "./persistence";
import {
    clearMachineSettings,
    DISK_MAX_MIB,
    DISK_MIN_MIB,
    RAM_MAX_MIB,
    RAM_MIN_MIB,
    readMachineSettings,
    saveDisk,
    saveRam,
} from "./settings";
import { DISK_BYTES } from "../generated/diskRevision";

export interface CommandActions {
    /** Reload the page, e.g. after changing the machine's sizing. */
    reload: () => void;
}

/** The token the in-guest helper prints on ttyS0. */
export const HOST_COMMAND_PATTERN = /WEBIAN-HOST-CMD[:\s]+([a-z]+)(?:[:\s]+(\d+))?/g;

const MiB = 1024 * 1024;
const mib = (bytes: number) => Math.round(bytes / MiB);

function restartSoon(actions: CommandActions) {
    // Let the console message land before the page goes away.
    window.setTimeout(actions.reload, 250);
}

async function describeSession() {
    const snapshot = await loadDiskSnapshot();
    if (!snapshot) return null;
    return {
        blocks: snapshot.blocks,
        mib: +(snapshot.data.byteLength / MiB).toFixed(1),
        savedAt: new Date(snapshot.savedAt).toISOString(),
        valid: snapshot.version === SNAPSHOT_VERSION && snapshot.diskId === DISK_REVISION,
    };
}

export function installCommands(actions: CommandActions) {
    const settings = readMachineSettings();

    const help = () => {
        const lines = [
            "webbian commands (page console):",
            "  webbian.info()            machine sizing and the saved session",
            "  webbian.ram()             emulated RAM in MiB (default 512)",
            `  webbian.ram(1024)         set it (${RAM_MIN_MIB}-${RAM_MAX_MIB}) and restart`,
            "  webbian.disk()            emulated disk in MiB (default 1024)",
            `  webbian.disk(4096)        set it (${DISK_MIN_MIB}-${DISK_MAX_MIB}) and restart`,
            "  webbian.reset()           erase the saved session, keep the sizing",
            "  webbian.reset(true)       erase the session and the sizing",
            "  webbian.clear()           erase everything stored (IndexedDB + sizing)",
            "  webbian.run('disk 2048')  the same commands as text",
            "",
            "Also: ?ram=1024&disk=4096 in the URL (applied once, then forgotten).",
            "Inside Debian: webbian reset | webbian clear | webbian ram 1024 | webbian disk 4096",
        ];
        for (const line of lines) console.info(`[webbian] ${line}`);
        return lines.join("\n");
    };

    const info = async () => {
        const session = await describeSession();
        const summary = {
            ramMib: settings.ramMib,
            diskMib: settings.diskMib,
            baseImageMib: mib(DISK_BYTES),
            diskRevision: DISK_REVISION.slice(0, 12),
            session,
            storage: navigator.storage?.estimate ? await navigator.storage.estimate() : null,
        };
        console.info("[webbian] machine", summary);
        return summary;
    };

    const ram = async (value?: number) => {
        if (value === undefined || Number.isNaN(Number(value))) {
            console.info(`[webbian] emulated RAM: ${settings.ramMib} MiB`);
            return settings.ramMib;
        }
        const applied = saveRam(Number(value));
        console.info(`[webbian] RAM set to ${applied} MiB — restarting`);
        restartSoon(actions);
        return applied;
    };

    const disk = async (value?: number) => {
        if (value === undefined || Number.isNaN(Number(value))) {
            console.info(`[webbian] emulated disk: ${settings.diskMib} MiB`);
            return settings.diskMib;
        }
        const applied = saveDisk(Number(value));
        console.info(
            `[webbian] disk set to ${applied} MiB — restarting (the filesystem grows at boot)`,
        );
        restartSoon(actions);
        return applied;
    };

    const reset = async (all = false) => {
        await clearSession();
        if (all) clearMachineSettings();
        console.info(
            all
                ? "[webbian] session and sizing erased — restarting clean"
                : "[webbian] session erased — restarting from the pristine disk",
        );
        restartSoon(actions);
    };

    const clear = async () => {
        await wipeStorage();
        clearMachineSettings();
        console.info("[webbian] all stored data erased — restarting from a pristine machine");
        restartSoon(actions);
    };

    const run = async (line: string) => {
        const [verb, argument] = line.trim().split(/\s+/);
        const value = argument === undefined ? undefined : Number(argument);
        switch ((verb || "").toLowerCase()) {
            case "help":
                return help();
            case "info":
                return info();
            case "ram":
            case "memory":
                return ram(value);
            case "disk":
            case "hda":
                return disk(value);
            case "reset":
                return reset(argument === "all");
            case "clear":
            case "wipe":
                return clear();
            default:
                console.warn(`[webbian] unknown command "${verb}" — try webbian.help()`);
                return help();
        }
    };

    const api = { help, info, ram, disk, reset, clear, run };
    (window as unknown as { webbian: typeof api }).webbian = api;
    console.info(
        "[webbian] commands ready — `webbian.help()` lists them (reset, clear, ram, disk, info)",
    );
    return api;
}

/** Parses the tokens the in-guest helper prints; safe to call per serial chunk. */
export function parseHostCommands(chunk: string): Array<{ verb: string; value: number | null }> {
    const found: Array<{ verb: string; value: number | null }> = [];
    const pattern = new RegExp(HOST_COMMAND_PATTERN.source, "g");
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(chunk))) {
        const value = match[2] === undefined ? null : Number(match[2]);
        found.push({ verb: match[1].toLowerCase(), value: Number.isFinite(value) ? value : null });
    }
    return found;
}
