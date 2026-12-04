/**
 * The synthesized tail of an enlarged disk, shared by the dev server and the
 * deployed Worker.
 *
 * v86 fetches the disk as 4 MiB part files. When the machine is configured
 * with more disk than the shipped image, the extra parts are simply zeros — one
 * compressed empty chunk is enough for all of them, so a 16 GiB disk costs no
 * extra assets. The guest grows the filesystem into it at boot (resize2fs).
 *
 * The bytes and the revision come from `scripts/make-disk-chunks.mjs`, so the
 * dev server, the Worker and the page always agree on one image.
 */

import { DISK_BYTES, ZERO_CHUNK_BASE64 } from "./generated/diskInfo.mjs";

export const CHUNK_BYTES = 4 * 1024 * 1024;
export { DISK_BYTES };

const CHUNK_PATTERN = /^\/disks\/webbian-(\d+)-(\d+)\.img\.zst$/;

/** Parses a disk part URL, or returns null when the path is something else. */
export function matchDiskChunk(pathname) {
    const match = CHUNK_PATTERN.exec(pathname || "");
    if (!match) return null;
    const start = Number(match[1]);
    const end = Number(match[2]);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
    return { start, end };
}

/** True when the part lies past the shipped image and fills one whole chunk. */
export function isSyntheticChunk(chunk) {
    return (
        chunk !== null &&
        chunk.start >= DISK_BYTES &&
        chunk.end - chunk.start === CHUNK_BYTES
    );
}

/** The compressed 4 MiB zero chunk, as bytes. */
export function decodeZeroChunk() {
    const binary = atob(ZERO_CHUNK_BASE64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
}
