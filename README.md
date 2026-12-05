# Webian

A real Debian (bookworm, i386) userland running entirely in the browser with
[v86](https://github.com/copy/v86): X11 + LXDE on the emulated VGA console, a
browser (Epiphany), terminal, file manager, editors, image tools and games, all
preinstalled.
The machine is 512 MiB of RAM by default, the disk is 3 GiB, and the guest can
grow the filesystem, wipe its session and switch sizing with the `webbian` shell
command (`webbian info`, `webbian ram 1024`, `webbian disk 4096`, `webbian reset`,
`webbian clear`).

```sh
npm install
npm run dev        # http://localhost:3000
```

## The disk image lives in the GitHub release

Freebuff Cloud archives the whole project (including this home directory) and
refuses a saved copy over 4 GiB, so the heavy data is kept in the repository's
**Releases**, not in the project or the saved copy:

- `webbian.img.zst` — the boot disk, a 3 GiB ext4 image **zstd-compressed in
  4 MiB parts** (~493 MB in total, ~517 MB as the asset). The deployed Worker
  streams each part to the page as a byte range of that asset, so the site ships
  no disk data and a deploy stays around 16 MB. The page fingerprints a saved
  session with the revision baked into `src/generated/diskRevision.ts`, and the
  chunk offsets live in the committed `server/generated/diskIndex.mjs`.
- `webbian-rootfs.tar.zst` — the image source tree (`rootfs`, ~1.6 GB
  compressed to ~553 MB), the only way to rebuild or edit the image.

Nothing heavy is kept locally; both are restored on demand:

```sh
npm run rootfs:pull     # download + unpack ~/webbian-image/rootfs
npm run image:ensure    # download the disk and regenerate public/disks
npm run image:chunks    # raw image -> public/disks (+ revision and index)
npm run image:pack      # parts -> ~/webbian-image/webbian.img.zst
npm run rootfs:pack     # rootfs -> ~/webbian-image/webbian-rootfs.tar.zst
npm run image:restore   # copy the local parts back into public/disks
npm run image:unpack -- <webbian.img.zst or URL>   # download + regenerate parts
npm run image:clean     # remove public/disks and dist again
```

`npm run build:sites` needs none of it: it checks the committed chunk index and
packages the app plus the Worker, which resolves every chunk against the release
asset. Only a **local** dev server needs `public/disks` (`npm run image:ensure`).

The compressed image is ~493 MB (~517 MB as the release asset), under GitHub's
2 GiB release-asset limit, so it belongs in the repository's Releases, not in its
history. Uploading a new image means replacing that one asset (`npm run
image:pack`) — the site picks it up on the next page load, and the page's chunk
URLs carry the revision, so a rebuilt disk is never stitched together from stale
browser-cached blocks.

## Connecting the GitHub repository

Create an empty repository (no README), then connect this project once:

```sh
git remote add origin git@github.com:<you>/webbian.git
git branch -M main
git push -u origin main
```

This sandbox has no GitHub credentials, so push from your machine if the remote
rejects it. Publish the compressed image as a release asset:

```sh
npm run image:pack
gh release create image ~/webbian-image/webbian.img.zst
```

or upload the same file through the repository's Releases page. Get the parts back
on any machine with:

```sh
npm run image:unpack -- https://github.com/uldeon/WEBBIAN/releases/download/image/webbian.img.zst
```

## Deploying the site

The Vite app (React + the v86 frontend) is hosted on **Freebuff Sites**; this was
deployed from its preview and production environments before the image moved out
of the project.

```sh
npm run build:sites     # vite build + worker bundle (~16 MB, no disk parts)
# deploy with the Freebuff Sites integration (preview and production)
npm run image:clean     # optional: drop the local chunks so Cloud saves less
```

The Worker answers `/disks/<revision>/webbian-<start>-<end>.img.zst` by fetching
that byte range of `webbian.img.zst` from the release, so a deploy carries only
the app, the kernel and the emulator. v86 asks for one 4 MiB chunk at a time, so
the page prefetches them in parallel (`src/vm/diskPrefetch.ts`) and the guest's
reads hit the immutable browser cache instead of one round trip each. If you
change the image, replace the release asset and run `image:chunks` so the index
and revision match.

## Updating the distro

```sh
npm run image:unpack -- <webbian.img.zst or URL>   # raw image in ~/webbian-image
unshare -rm bash
# inside the namespace: mount the image's filesystem, chroot into it, apt install
# packages, patch /etc/init.d/rcS or the LXDE session, then leave the namespace
npx mke2fs -q -F -t ext4 -L webbian -N 200000 -d .build/rootfs ~/webbian-image/webbian.img 3G
npm run image:pack      # replace the release asset with the new image
npm run image:clean
```

The guest's `/etc/init.d/rcS` grows the filesystem to `webbian disk` on boot and
starts X11 on the emulated VGA console; systemd runs it as `webbian-boot.service`
ate sysinit, and a serial getty with root autologin keeps ttyS0 as the shell the
page drives. The font cache is pre-warmed in the image (`fc-cache -f -s`):
letting fontconfig build it inside emulation costs seconds on every desktop
start.
