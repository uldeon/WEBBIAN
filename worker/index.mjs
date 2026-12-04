/**
 * Deployed entrypoint: the built app, the apt proxy and the disk tail.
 *
 * The dev server runs the same two routes as Vite middleware; without them a
 * deployment could not install packages or enlarge the disk, so the Worker owns
 * both in preview and production. Everything else is the static build.
 */

import { fetchDebian, proxyHeaders } from "../server/netProxy.mjs";
import {
    CHUNK_BYTES,
    DISK_BYTES,
    decodeZeroChunk,
    matchDiskChunk,
} from "../server/diskTail.mjs";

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
            if (chunk.start >= DISK_BYTES && chunk.end - chunk.start === CHUNK_BYTES) {
                return new Response(request.method === "HEAD" ? null : zeroChunk, {
                    headers: ZERO_CHUNK_HEADERS,
                });
            }
        }

        return env.ASSETS.fetch(request);
    },
};
