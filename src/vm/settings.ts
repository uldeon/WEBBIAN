/**
 * Machine sizing, kept in localStorage so it survives reloads.
 *
 * The disk is the shipped image plus a zero-filled tail: any size above the
 * image is served as synthetic chunks by the dev/preview server and grown into
 * the filesystem at boot, so choosing 4 GiB needs no extra assets.
 */

import { DISK_BYTES } from "../generated/diskRevision";

export const RAM_DEFAULT_MIB = 512;
export const RAM_MIN_MIB = 128;
export const RAM_MAX_MIB = 3072;
/** The shipped image is the floor: the disk cannot be smaller than it holds. */
export const DISK_MIN_MIB = DISK_BYTES / (1024 * 1024);
export const DISK_DEFAULT_MIB = DISK_MIN_MIB;
export const DISK_MAX_MIB = 16384;
/** The disk must land on a chunk boundary; the image is served in 4 MiB parts. */
export const DISK_STEP_MIB = 4;

const RAM_KEY = "webbian.ram";
const DISK_KEY = "webbian.disk";

export interface MachineSettings {
    ramMib: number;
    diskMib: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function readNumber(key: string): number | null {
    try {
        const raw = window.localStorage.getItem(key);
        if (!raw) return null;
        const value = Number.parseInt(raw, 10);
        return Number.isFinite(value) ? value : null;
    } catch {
        return null;
    }
}

function writeNumber(key: string, value: number) {
    try {
        window.localStorage.setItem(key, String(value));
    } catch {
        // Storage blocked: the machine simply boots with the default sizing.
    }
}

export function normaliseRam(mib: number): number {
    if (!Number.isFinite(mib)) return RAM_DEFAULT_MIB;
    return clamp(Math.round(mib / 16) * 16, RAM_MIN_MIB, RAM_MAX_MIB);
}

export function normaliseDisk(mib: number): number {
    if (!Number.isFinite(mib)) return DISK_DEFAULT_MIB;
    const stepped = Math.round(mib / DISK_STEP_MIB) * DISK_STEP_MIB;
    return clamp(stepped, DISK_MIN_MIB, DISK_MAX_MIB);
}

export function saveRam(mib: number): number {
    const value = normaliseRam(mib);
    writeNumber(RAM_KEY, value);
    return value;
}

export function saveDisk(mib: number): number {
    const value = normaliseDisk(mib);
    writeNumber(DISK_KEY, value);
    return value;
}

export function clearMachineSettings() {
    try {
        window.localStorage.removeItem(RAM_KEY);
        window.localStorage.removeItem(DISK_KEY);
    } catch {
        // Nothing to clear if storage is unavailable.
    }
}

/**
 * Drops `?ram=` / `?disk=` after they have been applied. They are saved, so a
 * later reload (including the one a `webbian disk …` command triggers) must not
 * keep re-applying the value the URL was opened with.
 */
function consumeSizingParams(params: URLSearchParams | null) {
    if (!params || (!params.has("ram") && !params.has("disk"))) return;
    try {
        const url = new URL(window.location.href);
        url.searchParams.delete("ram");
        url.searchParams.delete("disk");
        window.history.replaceState(window.history.state, "", url.toString());
    } catch {
        // No history API: the saved value still wins over the stale parameter
        // only until the next reload, which is acceptable degradation.
    }
}

/**
 * Reads the saved sizing, with `?ram=` / `?disk=` applied on top. A query
 * parameter is persisted, so pasting a URL behaves exactly like the command.
 */
export function readMachineSettings(): MachineSettings {
    let params: URLSearchParams | null = null;
    try {
        params = new URLSearchParams(window.location.search);
    } catch {
        params = null;
    }

    const urlRam = params?.get("ram") ?? "";
    const urlDisk = params?.get("disk") ?? "";
    let ramMib = readNumber(RAM_KEY) ?? RAM_DEFAULT_MIB;
    let diskMib = readNumber(DISK_KEY) ?? DISK_DEFAULT_MIB;

    if (urlRam) ramMib = saveRam(Number(urlRam));
    if (urlDisk) diskMib = saveDisk(Number(urlDisk));
    consumeSizingParams(params);

    return { ramMib: normaliseRam(ramMib), diskMib: normaliseDisk(diskMib) };
}
