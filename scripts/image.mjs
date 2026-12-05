/**
 * The 3 GiB boot disk lives in the GitHub release, not in this project.
 *
 * `scripts/make-disk-chunks.mjs` cuts the raw image into zstd-compressed 4 MiB
 * parts (~493 MB in total) and `npm run image:pack` concatenates them into the
 * single `webbian.img.zst` stream published as a GitHub release asset. The
 * deployed site does not ship the parts: the Worker streams each one as a byte
 * range of that asset, so a deploy stays around 16 MB. The image source tree
 * (`rootfs`, ~1.6 GB) is a second release asset, `webbian-rootfs.tar.zst`, so
 * the saved Cloud copy of this home directory stays under the 4 GiB limit.
 *
 *     npm run rootfs:pull     # download + unpack the image source tree
 *     npm run image:chunks    # raw image -> public/disks (+ revision and index)
 *     npm run image:pack      # parts -> ~/webbian-image/webbian.img.zst
 *     npm run rootfs:pack     # rootfs -> ~/webbian-image/webbian-rootfs.tar.zst
 *     npm run image:restore   # copy the local parts back into public/disks
 *     npm run image:unpack -- <release asset or URL>   # download them instead
 *     npm run image:clean     # remove public/disks and dist again
 *
 * A local dev server needs `public/disks` (`image:ensure` restores it from the
 * release asset); a deploy does not.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import zlib from "node:zlib";

const root = process.cwd();
const disksDir = path.join(root, "public", "disks");
const distDir = path.join(root, "dist");
const imageDir = path.join(os.homedir(), "webbian-image");
const packedImage = path.join(imageDir, "webbian.img.zst");
const rawImage = path.join(imageDir, "webbian.img");
const localDisks = path.join(imageDir, "disks");
const chunkName = /^webbian-(\d+)-(\d+)\.img\.zst$/;
const releaseUrl =
    "https://github.com/uldeon/WEBBIAN/releases/download/image/webbian.img.zst";
const rootfsDir = path.join(imageDir, "rootfs");
const rootfsPack = path.join(imageDir, "webbian-rootfs.tar.zst");
const rootfsUrl =
    "https://github.com/uldeon/WEBBIAN/releases/download/image/webbian-rootfs.tar.zst";

/** The part files, in disk order. */
function chunkNames(dir) {
    return fs
        .readdirSync(dir)
        .filter((name) => chunkName.test(name))
        .sort((a, b) => Number(chunkName.exec(a)[1]) - Number(chunkName.exec(b)[1]));
}

function mib(bytes) {
    return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
}

/** Concatenate the parts into one zstd stream of 4 MiB frames. */
async function pack() {
    if (!fs.existsSync(path.join(disksDir, "disk-revision.json"))) {
        throw new Error(
            "public/disks is missing. Run `npm run image:restore` or `npm run image:unpack` first.",
        );
    }
    const names = chunkNames(disksDir);
    fs.mkdirSync(imageDir, { recursive: true });
    const handle = await fs.promises.open(packedImage, "w");
    let total = 0;
    for (const name of names) {
        const data = await fs.promises.readFile(path.join(disksDir, name));
        await handle.write(data);
        total += data.length;
    }
    await handle.close();
    console.log(`packed ${names.length} parts -> ${packedImage} (${mib(total)})`);
    console.log(
        "upload it as a Release asset: gh release create image " +
            "~/webbian-image/webbian.img.zst",
    );
}

/** Copy the parts kept next to the image back into the project. */
function restore() {
    if (fs.existsSync(path.join(disksDir, "disk-revision.json"))) {
        console.log("public/disks is already restored");
        return;
    }
    if (!fs.existsSync(localDisks)) {
        throw new Error(
            `no local parts at ${localDisks}. ` +
                "Run `npm run image:unpack -- <release asset or URL>` instead.",
        );
    }
    fs.rmSync(disksDir, { recursive: true, force: true });
    fs.cpSync(localDisks, disksDir, { recursive: true });
    console.log(`restored ${chunkNames(disksDir).length} parts from ${localDisks}`);
}

/**
 * Download (or read) the packed image, decompress it outside the project and
 * regenerate `public/disks` from it. This is the deploy path on a fresh machine.
 */
async function unpack(source) {
    if (!source) throw new Error("usage: npm run image:unpack -- <webbian.img.zst|url>");
    fs.mkdirSync(imageDir, { recursive: true });
    let asset = source;
    if (/^https?:\/\//.test(source)) {
        asset = packedImage;
        const response = await fetch(source, { redirect: "follow" });
        if (!response.ok) {
            throw new Error(`download failed: ${response.status} ${response.url}`);
        }
        await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(asset));
        console.log(`downloaded ${mib(fs.statSync(asset).size)} -> ${asset}`);
    }
    await pipeline(
        fs.createReadStream(asset),
        zlib.createZstdDecompress(),
        fs.createWriteStream(rawImage),
    );
    console.log(`decompressed -> ${rawImage} (${mib(fs.statSync(rawImage).size)})`);
    const result = spawnSync(
        process.execPath,
        ["scripts/make-disk-chunks.mjs", rawImage, disksDir],
        { stdio: "inherit" },
    );
    if (result.status !== 0) throw new Error("make-disk-chunks.mjs failed");
    fs.rmSync(rawImage);
}

/** The number of `webbian-<start>-<end>.img.zst` parts in a directory. */
function partCount(dir) {
    return chunkNames(dir).length;
}

/**
 * Make sure `public/disks` exists before a build: the deployed page downloads
 * those parts, so a site built without them can never start the machine. The
 * parts come from the local copy next to the image, or from the release asset;
 * if neither works this throws instead of packaging an image-less site.
 */
async function ensure() {
    const revisionPath = path.join(disksDir, "disk-revision.json");
    if (fs.existsSync(revisionPath)) {
        const expected = JSON.parse(fs.readFileSync(revisionPath, "utf8")).chunks;
        if (partCount(disksDir) === expected) {
            console.log(`public/disks is in place (${expected} parts)`);
            return;
        }
        console.log("public/disks is incomplete, discarding it");
        fs.rmSync(disksDir, { recursive: true, force: true });
    }
    try {
        if (fs.existsSync(path.join(localDisks, "disk-revision.json"))) {
            restore();
        } else {
            console.log(`no local parts, downloading ${releaseUrl}`);
            await unpack(releaseUrl);
        }
        const expected = JSON.parse(
            fs.readFileSync(revisionPath, "utf8"),
        ).chunks;
        const parts = partCount(disksDir);
        if (parts !== expected) {
            throw new Error(`public/disks has ${parts} of ${expected} parts`);
        }
    } catch (error) {
        throw new Error(
            `the boot disk is missing and could not be restored (${
                error instanceof Error ? error.message : error
            }). Run \`npm run image:restore\`, or download it with ` +
                `\`npm run image:unpack -- ${releaseUrl}\`.`,
        );
    }
}

/** Remove the parts and the production build again so Cloud can save the project. */
async function chunks() {
    const image = path.join(os.homedir(), "webbian-image", "webbian.img");
    if (!fs.existsSync(image)) {
        throw new Error(`${image} is missing — unpack or rebuild the image first`);
    }
    const result = spawnSync(
        process.execPath,
        ["scripts/make-disk-chunks.mjs", image, "public/disks"],
        { stdio: "inherit" },
    );
    if (result.status !== 0) throw new Error("make-disk-chunks failed");
}

/** Pack the image source tree for its release asset. */
async function packRootfs() {
    if (!fs.existsSync(rootfsDir)) {
        throw new Error(`no image source at ${rootfsDir} — run \`rootfs:pull\``);
    }
    const result = spawnSync(
        "tar",
        ["--zstd", "-cf", rootfsPack, "-C", rootfsDir, "."],
        { stdio: "inherit" },
    );
    if (result.status !== 0) throw new Error("tar failed");
    console.log(
        `packed ${rootfsDir} -> ${rootfsPack} (${mib(
            fs.statSync(rootfsPack).size,
        )})`,
    );
    console.log("replace the `webbian-rootfs.tar.zst` release asset with it");
}

/** Download and unpack the image source tree, outside the project. */
async function pullRootfs() {
    if (fs.existsSync(rootfsDir) && fs.readdirSync(rootfsDir).length > 0) {
        console.log(`${rootfsDir} is already restored`);
        return;
    }
    fs.mkdirSync(rootfsDir, { recursive: true });
    const response = await fetch(rootfsUrl, { redirect: "follow" });
    if (!response.ok) {
        throw new Error(`download failed: ${response.status} ${rootfsUrl}`);
    }
    await new Promise((resolve, reject) => {
        const child = spawn("tar", ["--zstd", "-x", "-C", rootfsDir], {
            stdio: ["pipe", "inherit", "inherit"],
        });
        child.on("error", reject);
        child.on("close", (code) =>
            code === 0 ? resolve() : reject(new Error(`tar exited ${code}`)),
        );
        Readable.fromWeb(response.body).pipe(child.stdin);
    });
    console.log(`restored ${rootfsDir} from ${rootfsUrl}`);
}

function clean() {
    fs.rmSync(disksDir, { recursive: true, force: true });
    fs.rmSync(distDir, { recursive: true, force: true });
    console.log("removed public/disks and dist");
}

const [command, argument] = process.argv.slice(2);
try {
    if (command === "pack") await pack();
    else if (command === "chunks") await chunks();
    else if (command === "restore") restore();
    else if (command === "unpack") await unpack(argument);
    else if (command === "ensure") await ensure();
    else if (command === "clean") clean();
    else if (command === "rootfs") await packRootfs();
    else if (command === "rootfs:pull") await pullRootfs();
    else {
        console.error(
            "usage: node scripts/image.mjs " +
                "chunks|pack|rootfs|rootfs:pull|restore|unpack|ensure|clean",
        );
        process.exit(1);
    }
} catch (error) {
    console.error(`image: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
}
