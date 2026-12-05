import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { diskExtend } from "./server/diskExtend.mjs";
import { netProxy } from "./server/netProxy.mjs";

// The preview is served through a platform hostname, so both Freebuff preview
// domains are accepted by default; VITE_ALLOWED_HOSTS still overrides this.
const allowedHosts = (
    process.env.VITE_ALLOWED_HOSTS || "localhost,127.0.0.1,.freebuff.site,.style.dev"
)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

// Chunk URLs carry the image revision so a rebuilt disk never comes from a stale
// browser cache; the dev server serves the parts under their plain file names.
const stripDiskRevision = (req, res, next) => {
    if (req.url) {
        const match = /^\/disks\/[0-9a-f]{12}\/(.*)$/.exec(req.url);
        if (match) req.url = `/disks/${match[1]}`;
    }
    next();
};

const cacheHeaders = (req, res, next) => {
    // Disk chunks and machine assets never change under their names; the disk
    // manifest does (it carries the image hash the session store validates
    // against), so it is deliberately left out of the immutable set.
    if (req.url && /^\/(boot|v86)\//.test(req.url)) {
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    } else if (req.url && /^\/disks\/(?:[0-9a-f]{12}\/)?webbian-\d+-\d+\.img\.zst$/.test(req.url)) {
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    } else if (req.url && req.url.startsWith("/disks/")) {
        res.setHeader("Cache-Control", "no-store");
    }
    next();
};

const netPlugin = {
    name: "webbian-net-proxy",
    configureServer(server) {
        // Before the static middleware: a chunk past the end of the image is
        // served as zeros, which is what makes an enlarged disk possible.
        server.middlewares.use(stripDiskRevision);
        server.middlewares.use(diskExtend());
        server.middlewares.use(cacheHeaders);
        server.middlewares.use(netProxy);
    },
    configurePreviewServer(server) {
        server.middlewares.use(stripDiskRevision);
        server.middlewares.use(diskExtend());
        server.middlewares.use(cacheHeaders);
        server.middlewares.use(netProxy);
    },
};

export default defineConfig({
    plugins: [react(), netPlugin],
    server: {
        host: "0.0.0.0",
        port: 3000,
        strictPort: true,
        allowedHosts,
        watch: {
            ignored: ["**/.build/**", "**/public/disks/**"],
        },
    },
    preview: {
        host: "0.0.0.0",
        port: 3000,
        strictPort: true,
        allowedHosts,
    },
    // `dist` is what gets deployed: the app, the v86 bundle and the disk
    // parts. `npm run build:sites` then bundles the Worker that serves the two
    // routes which only existed as dev middleware (apt proxy, disk tail), and
    // writes the Sites manifest pointing at this directory.
    base: "/",
    build: {
        target: "es2022",
        outDir: "dist",
        emptyOutDir: true,
        chunkSizeWarningLimit: 2500,
    },
});
