#!/usr/bin/env node
// Copies third-party browser assets we self-host into public/ (git-ignored; regenerated on dev/build):
//  - webtorrent.min.js : the official prebuilt ESM browser bundle. We load it with a runtime import()
//    so the bundler never tries to polyfill WebTorrent's Node dependencies (CLAUDE.md rule 3a).
//  - webtorrent-sw.js  : WebTorrent's streaming worker; sw.js `importScripts` it (single root-scope worker).
//  - ffmpeg/*          : ffmpeg.wasm wrapper + core (audio conversion on the Publish page).
import { copyFileSync, cpSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pub = join(here, '..', 'public');
// pnpm links each dependency into this package's node_modules; some packages don't export package.json, so go by path.
const pkgDir = (name) => join(here, '..', 'node_modules', name);

mkdirSync(join(pub, 'vendor'), { recursive: true });
mkdirSync(join(pub, 'ffmpeg'), { recursive: true });

const wt = join(pkgDir('webtorrent'), 'dist');
copyFileSync(join(wt, 'webtorrent.min.js'), join(pub, 'vendor', 'webtorrent.min.js'));
copyFileSync(join(wt, 'sw.min.js'), join(pub, 'webtorrent-sw.js'));

// ffmpeg.wasm (the Publish page converts MP3/WAV/FLAC/OGG to AAC in the browser). The JS wrapper spawns a Worker
// from a computed URL, which bundlers can't follow, so its ESM files are served as-is and imported at runtime
// (same approach as WebTorrent above). Self-hosted: we never execute a CDN-served binary.
cpSync(join(pkgDir('@ffmpeg/ffmpeg'), 'dist', 'esm'), join(pub, 'ffmpeg', 'lib'), {
  recursive: true,
});
for (const f of ['ffmpeg-core.js', 'ffmpeg-core.wasm']) {
  copyFileSync(join(pkgDir('@ffmpeg/core'), 'dist', 'esm', f), join(pub, 'ffmpeg', f));
}

console.log('vendor assets copied to public/');
