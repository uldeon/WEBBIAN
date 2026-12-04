/**
 * Same-origin Debian package proxy for v86's `fetch` network backend.
 *
 * The guest only speaks HTTP on port 80, so v86 hands the full guest URL to the
 * page, which calls `/api/net?url=…`. Both the dev server and the deployed
 * Worker run this module: the guest never needs to reach Debian directly, and
 * egress is restricted to Debian's archive hosts so this cannot be used as an
 * open relay.
 */

const ALLOWED_HOSTS = new Set([
    "deb.debian.org",
    "security.debian.org",
    "ftp.debian.org",
    "snapshot.debian.org",
]);

const ALLOWED_SUFFIX = ".debian.org";

export function isAllowedHost(hostname) {
    const host = hostname.toLowerCase();
    return ALLOWED_HOSTS.has(host) || host.endsWith(ALLOWED_SUFFIX);
}

/**
 * Proxies one request with Web APIs only, so the deployed Worker can call it.
 * The body is streamed where the runtime supports it.
 */
export async function fetchDebian(target, method = "GET", range) {
    const url = new URL(target);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
        throw Object.assign(new Error("Only HTTP(S) URLs are supported"), { status: 400 });
    }
    if (!isAllowedHost(url.hostname)) {
        throw Object.assign(new Error(`Host not allowed: ${url.hostname}`), { status: 403 });
    }

    const headers = {
        "user-agent": "Webian/1.0 (Debian apt proxy)",
        accept: "*/*",
        "accept-encoding": "identity",
    };
    if (range) headers.range = range;

    const upstream = await fetch(url, {
        method,
        redirect: "follow",
        headers,
    });

    if (!isAllowedHost(new URL(upstream.url).hostname)) {
        throw Object.assign(new Error("Upstream redirected off the Debian archive"), {
            status: 502,
        });
    }

    return {
        status: upstream.status,
        headers: upstream.headers,
        // A HEAD response has no body, and the Worker rejects a stream for it.
        body: method === "HEAD" ? null : upstream.body,
    };
}

/** Copies the headers worth passing through from the Debian archive. */
export function proxyHeaders(upstream) {
    const headers = {};
    for (const name of [
        "content-type",
        "content-length",
        "last-modified",
        "etag",
        "accept-ranges",
        "content-range",
    ]) {
        const value = upstream.get(name);
        if (value) headers[name] = value;
    }
    if (!headers["content-type"]) headers["content-type"] = "application/octet-stream";
    headers["cache-control"] = "public, max-age=300";
    headers["x-webbian-proxy"] = "1";
    return headers;
}

/** Vite dev-server middleware (Node). */
export async function netProxy(req, res, next) {
    let requestUrl;
    try {
        requestUrl = new URL(req.url, "http://webbian.local");
    } catch {
        return next();
    }
    if (requestUrl.pathname !== "/api/net") return next();

    if (req.method !== "GET" && req.method !== "HEAD") {
        res.statusCode = 405;
        res.setHeader("content-type", "text/plain; charset=utf-8");
        return res.end("Only GET and HEAD are supported by the apt proxy.\n");
    }

    const target = requestUrl.searchParams.get("url");
    if (!target) {
        res.statusCode = 400;
        res.setHeader("content-type", "text/plain; charset=utf-8");
        return res.end("Missing ?url= parameter.\n");
    }

    try {
        const result = await fetchDebian(target, req.method, req.headers.range);
        const headers = proxyHeaders(result.headers);
        // Node needs the body untiled so content-length stays meaningful.
        const body = result.body ? Buffer.from(await new Response(result.body).arrayBuffer()) : null;
        if (body) headers["content-length"] = String(body.length);

        res.statusCode = result.status;
        for (const [name, value] of Object.entries(headers)) {
            if (name !== "content-length" || body) res.setHeader(name, value);
        }
        res.end(body ?? undefined);
    } catch (error) {
        const status = error?.status || 502;
        res.statusCode = status;
        res.setHeader("content-type", "text/plain; charset=utf-8");
        res.end(`apt proxy error: ${error?.message || error}\n`);
    }
}
