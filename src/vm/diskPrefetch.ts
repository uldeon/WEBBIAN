import { DISK_BYTES, DISK_CHUNK_BYTES, diskChunkUrl } from "../generated/diskRevision";

/**
 * Chunks fetched at once.
 *
 * Every chunk is a byte range of the release asset, served through the Worker,
 * so each one costs a round trip. v86 asks for them one at a time as the guest
 * reads blocks; a boot that waited on that was minutes of pure latency. A dozen
 * in flight keeps the image ahead of the guest without starving its own reads.
 */
const CONCURRENCY = 12;

export interface DiskPrefetch {
    /** Stops scheduling new chunks; requests already in flight finish on their own. */
    cancel(): void;
}

/**
 * Warms the browser cache with the disk image the machine is about to boot.
 *
 * The chunk responses are `immutable`, so fetching the same URLs v86 will ask
 * for turns its reads into cache hits. Failures are ignored on purpose: v86
 * still has its own on-demand path, this only makes it faster.
 */
export function prefetchDiskChunks(): DiskPrefetch {
    const total = Math.ceil(DISK_BYTES / DISK_CHUNK_BYTES);
    let next = 0;
    let active = 0;
    let cancelled = false;

    const pump = () => {
        while (!cancelled && active < CONCURRENCY && next < total) {
            const index = next;
            next += 1;
            active += 1;
            const start = index * DISK_CHUNK_BYTES;
            fetch(diskChunkUrl(start, start + DISK_CHUNK_BYTES))
                .then((response) => (response.ok ? response.arrayBuffer() : null))
                .catch(() => null)
                .finally(() => {
                    active -= 1;
                    pump();
                });
        }
    };

    pump();

    return {
        cancel() {
            cancelled = true;
        },
    };
}
