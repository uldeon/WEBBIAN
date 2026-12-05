/**
 * Packages the production build for Freebuff Sites.
 *
 * `dist` is the app's static build only — the boot disk never travels with it.
 * The Worker adds the routes that only existed as dev-server middleware (apt
 * proxy, disk chunks from the release asset, zero-filled disk tail) and is
 * bundled here into `worker-build/index.js`. Run through `npm run build:sites`.
 */

import fs from "node:fs";
import path from "node:path";
import { build } from "esbuild";

// The manifest sits at the workspace root so `assetsDirectory` and the module
// path stay plain sibling paths, and only public build output is uploaded.
const manifestPath = "sites.manifest.json";
const workerOut = path.join("worker-build", "index.js");

if (!fs.existsSync("dist/index.html")) {
    throw new Error("dist/index.html is missing — run the production build first");
}

// The boot disk is not part of the deploy: the Worker streams each chunk as a
// byte range of the release asset, so the build only needs the committed index.
const { CHUNK_BYTES: INDEX_CHUNK_BYTES, CHUNKS } = await import(
    "../server/generated/diskIndex.mjs"
);
const { DISK_BYTES: IMAGE_BYTES } = await import("../server/generated/diskInfo.mjs");
const expectedChunks = Math.ceil(IMAGE_BYTES / INDEX_CHUNK_BYTES);
if (!Array.isArray(CHUNKS) || CHUNKS.length !== expectedChunks) {
    throw new Error(
        `server/generated/diskIndex.mjs has ${CHUNKS?.length ?? 0} chunks, the image needs ${expectedChunks} — run \`npm run image:chunks\``,
    );
}

fs.mkdirSync(path.dirname(workerOut), { recursive: true });
await build({
    entryPoints: ["worker/index.mjs"],
    bundle: true,
    format: "esm",
    platform: "neutral",
    target: "es2022",
    outfile: workerOut,
    logLevel: "warning",
});

// Paths resolve relative to the manifest, so the uploaded assets are `dist`
// and the worker module is the bundle next to this file.
const manifest = {
    entrypoint: "index.js",
    compatibilityDate: "2026-12-01",
    modules: [{ name: "index.js", type: "esm", path: "worker-build/index.js" }],
    assetsDirectory: "dist",
    spa: true,
};
fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

// Keep the deploy small: the page loads the chunks from the release asset
// through the Worker, so nothing under `dist/disks` belongs in the deploy.
const disksOut = path.join("dist", "disks");
if (fs.existsSync(disksOut)) {
    fs.rmSync(disksOut, { recursive: true, force: true });
}

const bytes = fs.statSync(workerOut).size;
console.log(`worker bundle: ${workerOut} (${(bytes / 1024).toFixed(1)} KiB)`);
console.log(`manifest: ${manifestPath} (assets: dist)`);
console.log(`boot disk: ${CHUNKS.length} chunks streamed from the release`);
