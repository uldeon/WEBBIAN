// server/netProxy.mjs
var ALLOWED_HOSTS = /* @__PURE__ */ new Set([
  "deb.debian.org",
  "security.debian.org",
  "ftp.debian.org",
  "snapshot.debian.org"
]);
var ALLOWED_SUFFIX = ".debian.org";
function isAllowedHost(hostname) {
  const host = hostname.toLowerCase();
  return ALLOWED_HOSTS.has(host) || host.endsWith(ALLOWED_SUFFIX);
}
async function fetchDebian(target, method = "GET", range) {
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
    "accept-encoding": "identity"
  };
  if (range) headers.range = range;
  const upstream = await fetch(url, {
    method,
    redirect: "follow",
    headers
  });
  if (!isAllowedHost(new URL(upstream.url).hostname)) {
    throw Object.assign(new Error("Upstream redirected off the Debian archive"), {
      status: 502
    });
  }
  return {
    status: upstream.status,
    headers: upstream.headers,
    // A HEAD response has no body, and the Worker rejects a stream for it.
    body: method === "HEAD" ? null : upstream.body
  };
}
function proxyHeaders(upstream) {
  const headers = {};
  for (const name of [
    "content-type",
    "content-length",
    "last-modified",
    "etag",
    "accept-ranges",
    "content-range"
  ]) {
    const value = upstream.get(name);
    if (value) headers[name] = value;
  }
  if (!headers["content-type"]) headers["content-type"] = "application/octet-stream";
  headers["cache-control"] = "public, max-age=300";
  headers["x-webbian-proxy"] = "1";
  return headers;
}

// server/generated/diskInfo.mjs
var DISK_BYTES = 3221225472;
var ZERO_CHUNK_BASE64 = "KLUv/YBYAABAAEwAAAgAAQD8/+ROCAIAEAACABAAAgAQAAIAEAACABAAAgAQAAIAEAACABAAAgAQAAIAEAACABAAAgAQAAIAEAACABAAAgAQAAIAEAACABAAAgAQAAIAEAACABAAAgAQAAIAEAACABAAAgAQAAIAEAACABAAAgAQAAIAEAACABAAAgAQAAMAEAA=";

// server/diskTail.mjs
var CHUNK_BYTES = 4 * 1024 * 1024;
var CHUNK_PATTERN = /^\/disks\/webbian-(\d+)-(\d+)\.img\.zst$/;
function matchDiskChunk(pathname) {
  const match = CHUNK_PATTERN.exec(pathname || "");
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return { start, end };
}
function decodeZeroChunk() {
  const binary = atob(ZERO_CHUNK_BASE64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

// worker/index.mjs
var zeroChunk = decodeZeroChunk();
var ZERO_CHUNK_HEADERS = {
  "content-type": "application/octet-stream",
  "content-length": String(zeroChunk.byteLength),
  "cache-control": "public, max-age=31536000, immutable",
  "access-control-allow-origin": "*"
};
var text = (status, message) => new Response(message, {
  status,
  headers: { "content-type": "text/plain; charset=utf-8" }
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
      headers: proxyHeaders(result.headers)
    });
  } catch (error) {
    return text(
      error?.status || 502,
      `apt proxy error: ${error?.message || error}
`
    );
  }
}
var index_default = {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/net") {
      return serveAptProxy(request, url);
    }
    const chunk = matchDiskChunk(url.pathname);
    if (chunk) {
      if (chunk.start >= DISK_BYTES && chunk.end - chunk.start === CHUNK_BYTES) {
        return new Response(request.method === "HEAD" ? null : zeroChunk, {
          headers: ZERO_CHUNK_HEADERS
        });
      }
    }
    return env.ASSETS.fetch(request);
  }
};
export {
  index_default as default
};
