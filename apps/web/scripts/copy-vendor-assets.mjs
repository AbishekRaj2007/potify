#!/usr/bin/env node
// Copies third-party browser assets we self-host into public/ (git-ignored; regenerated on dev/build):
//  - webtorrent.min.js : the official prebuilt ESM browser bundle. We load it with a runtime import()
//    so the bundler never tries to polyfill WebTorrent's Node dependencies (CLAUDE.md rule 3a).
//  - webtorrent-sw.js  : WebTorrent's streaming worker; sw.js `importScripts` it (single root-scope worker).
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pub = join(here, '..', 'public');
// pnpm links each dependency into this package's node_modules; some packages don't export package.json, so go by path.
const pkgDir = (name) => join(here, '..', 'node_modules', name);

mkdirSync(join(pub, 'vendor'), { recursive: true });

const wt = join(pkgDir('webtorrent'), 'dist');
copyFileSync(join(wt, 'webtorrent.min.js'), join(pub, 'vendor', 'webtorrent.min.js'));
copyFileSync(join(wt, 'sw.min.js'), join(pub, 'webtorrent-sw.js'));

console.log('vendor assets copied to public/');
