/**
 * Deployed entrypoint: the built app, the apt proxy, the disk chunks and the tail.
 *
 * The dev server runs the same routes as Vite middleware; the Worker owns them in
 * preview and production so a deployment can install packages, stream the boot
 * image from the release asset and enlarge the disk. Everything else is the
 * static build.
 */

import { fetchDebian, proxyHeaders } from "../server/netProxy.mjs";
import {
    CHUNK_BYTES,
    DISK_BYTES,
    decodeZeroChunk,
    matchDiskChunk,
} from "../server/diskTail.mjs";
import { RELEASE_URL, CHUNKS } from "../server/generated/diskIndex.mjs";

const zeroChunk = decodeZeroChunk();

const ZERO_CHUNK_HEADERS = {
    "content-type": "application/octet-stream",
    "content-length": String(zeroChunk.byteLength),
    "cache-control": "public, max-age=31536000, immutable",
    "access-control-allow-origin": "*",
};

const text = (status, message) =>
    new Response(message, {
        status,
        headers: { "content-type": "text/plain; charset=utf-8" },
    });

/**
 * One disk chunk, fetched as a byte range of the release asset.
 *
 * The ~493 MiB image lives in the GitHub release, not in the deploy, so the
 * site stays small and the browser still gets its 4 MiB chunks on demand.
 */
async function serveReleaseChunk(request, chunk) {
    const index = chunk.start / CHUNK_BYTES;
    const entry = CHUNKS[index];
    if (!entry) return null;
    const [offset, length] = entry;

    const upstream = await fetch(RELEASE_URL, {
        headers: { range: `bytes=${offset}-${offset + length - 1}` },
    });
    if (!upstream.ok) {
        return text(502, `release asset error: ${upstream.status}\n`);
    }

    // A short range response would otherwise reach v86 as zstd garbage behind a
    // content-length that promises more than the body carries.
    let body = null;
    if (request.method !== "HEAD") {
        const buffer = await upstream.arrayBuffer();
        if (buffer.byteLength !== length) {
            return text(
                502,
                `release asset returned ${buffer.byteLength} of ${length} bytes\n`,
            );
        }
        body = buffer;
    }

    return new Response(body, {
        status: 200,
        headers: {
            "content-type": "application/octet-stream",
            "content-length": String(length),
            "cache-control": "public, max-age=31536000, immutable",
            "access-control-allow-origin": "*",
            "accept-ranges": "bytes",
        },
    });
}

async function serveAptProxy(request, url) {
    if (request.method !== "GET" && request.method !== "HEAD") {
        return text(405, "Only GET and HEAD are supported by the apt proxy.\n");
    }
    const target = url.searchParams.get("url");
    if (!target) return text(400, "Missing ?url= parameter.\n");

    try {
        const result = await fetchDebian(target, request.method, request.headers.get("range"));
        return new Response(result.body, {
            status: result.status,
            headers: proxyHeaders(result.headers),
        });
    } catch (error) {
        return text(
            error?.status || 502,
            `apt proxy error: ${error?.message || error}\n`,
        );
    }
}

export default {
    async fetch(request, env) {
        const url = new URL(request.url);

        if (url.pathname === "/api/net") {
            return serveAptProxy(request, url);
        }

        // Checked before the static assets, because the SPA fallback would
        // otherwise answer a chunk past the shipped image with index.html.
        const chunk = matchDiskChunk(url.pathname);
        if (chunk) {
            // A disk path that is not exactly one chunk must not fall through to
            // the SPA fallback: index.html would reach v86 as if it were zstd data.
            if (chunk.end - chunk.start !== CHUNK_BYTES) {
                return text(404, "Unknown disk chunk.\n");
            }
            if (chunk.start >= DISK_BYTES) {
                return new Response(request.method === "HEAD" ? null : zeroChunk, {
                    headers: ZERO_CHUNK_HEADERS,
                });
            }
            const disk = await serveReleaseChunk(request, chunk);
            return disk ?? text(404, "Unknown disk chunk.\n");
        }

        return env.ASSETS.fetch(request);
    },
};
