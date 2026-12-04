/**
 * Packages the production build for Freebuff Sites.
 *
 * `dist` is the app's static build (including the disk parts), and the Worker
 * adds the two routes that only existed as dev-server middleware: the apt proxy
 * and the disk tail. Run through `npm run build:sites`.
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

const bytes = fs.statSync(workerOut).size;
console.log(`worker bundle: ${workerOut} (${(bytes / 1024).toFixed(1)} KiB)`);
console.log(`manifest: ${manifestPath} (assets: dist)`);
