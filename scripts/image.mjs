/**
 * The 3 GiB boot disk lives outside this project.
 *
 * It ships zstd-compressed in 4 MiB parts (`public/disks/webbian-<start>-<end>.img.zst`,
 * ~512 MB total) and those parts are what the page downloads. Freebuff Cloud saves
 * a copy of the whole project, so the parts are put back only when a deploy or a
 * local boot needs them and removed again afterwards:
 *
 *     npm run image:restore   # copy the local parts back into public/disks
 *     npm run image:unpack -- <release asset or URL>   # download them instead
 *     npm run image:clean     # remove public/disks and dist again
 *
 * `npm run image:pack` turns the parts into one `webbian.img.zst` stream. Upload
 * that (~512 MB, under GitHub's 2 GiB release-asset limit) as a Release asset so
 * the image can be fetched on any machine without keeping it in git.
 */
import { spawnSync } from "node:child_process";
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

/** Remove the parts and the production build again so Cloud can save the project. */
function clean() {
    fs.rmSync(disksDir, { recursive: true, force: true });
    fs.rmSync(distDir, { recursive: true, force: true });
    console.log("removed public/disks and dist");
}

const [command, argument] = process.argv.slice(2);
try {
    if (command === "pack") await pack();
    else if (command === "restore") restore();
    else if (command === "unpack") await unpack(argument);
    else if (command === "clean") clean();
    else {
        console.error("usage: node scripts/image.mjs pack|restore|unpack|clean");
        process.exit(1);
    }
} catch (error) {
    console.error(`image: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
}
