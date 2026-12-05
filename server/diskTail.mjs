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

import { CHUNK_BYTES } from "./generated/diskIndex.mjs";
import { DISK_BYTES, ZERO_CHUNK_BASE64 } from "./generated/diskInfo.mjs";

// Both come from generated code so the page, the Worker and the scripts can
// never disagree about the chunk layout of one image.
export { CHUNK_BYTES, DISK_BYTES };

// Chunk URLs may carry the image revision (12 hex characters) so a rebuilt disk
// invalidates the browser cache instead of reusing the previous image's blocks.
const CHUNK_PATTERN = /^\/disks\/(?:[0-9a-f]{12}\/)?webbian-(\d+)-(\d+)\.img\.zst$/;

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
