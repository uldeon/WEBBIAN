# Webian

A real Debian (bookworm, i386) userland running entirely in the browser with
[v86](https://github.com/copy/v86): X11 + JWM on the emulated VGA console, a
terminal, file manager, editors, browser, image tools and games, all preinstalled.
The machine is 512 MiB of RAM by default, the disk is 3 GiB, and the guest can
grow the filesystem, wipe its session and switch sizing with the `webbian` shell
command (`webbian info`, `webbian ram 1024`, `webbian disk 4096`, `webbian reset`,
`webbian clear`).

```sh
npm install
npm run dev        # http://localhost:3000
```

## The disk image lives outside this project

Freebuff Cloud archives the whole project and refuses a saved copy over 4 GiB. The
image tree (raw disk, rootfs, emulator test profiles) used to be ~8 GB, so it is
kept outside the project and only the compressed disk parts are put back when a
deploy or a local boot needs them.

- The boot disk is a 3 GiB ext4 image, shipped **zstd-compressed in 4 MiB parts**
  (`public/disks/webbian-<start>-<end>.img.zst`, ~512 MB in total) plus
  `public/disks/disk-revision.json`, which the page uses to fingerprint a saved
  session against the image.
- `public/disks` is not in git (see `.gitignore`). `scripts/make-disk-chunks.mjs`
  generates it from the raw image, and `scripts/image.mjs` moves it in and out:

```sh
npm run image:pack      # parts -> ~/webbian-image/webbian.img.zst for a release
npm run image:restore   # copy the local parts back into public/disks
npm run image:unpack -- <webbian.img.zst or URL>   # download + regenerate parts
npm run image:clean     # remove public/disks and dist again
```

The compressed image is ~512 MB, under GitHub's 2 GiB release-asset limit, so it
belongs in the repository's Releases, not in its history.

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
npm run image:restore   # put public/disks back
npm run build:sites     # vite build + worker bundle + sites.manifest.json
# deploy with the Freebuff Sites integration (preview and production)
npm run image:clean     # remove public/disks and dist so Cloud can save the project
```

The deployed site keeps serving the parts from its own uploaded assets; nothing
needs them locally between deploys. Run `image:clean` before ending a session and
`image:restore` (or `image:unpack`) before the next deploy or local boot.

## Updating the distro

```sh
npm run image:unpack -- <webbian.img.zst or URL>   # raw image in ~/webbian-image
unshare -rm bash
# inside the namespace: mount the image's filesystem, chroot into it, apt install
# packages, patch /etc/init.d/rcS and /etc/inittab, then leave the namespace
npx mke2fs -q -F -t ext4 -L webbian -N 200000 -d .build/rootfs ~/webbian-image/webbian.img 3G
npm run image:pack      # replace the release asset with the new image
npm run image:clean
```

The guest's `/etc/init.d/rcS` grows the filesystem to `webbian disk` on boot and
starts X11 on the emulated VGA console; the serial console on ttyS0 stays a root
shell for `apt`.
