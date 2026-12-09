/**
 * "Mirror on the site": copy a song into the web app's own public folder so the deployed site serves it too, and add
 * that address as a mirror (docs/multi-source.md). Songs then keep playing when the publisher's Mac is off.
 *
 * The file goes to apps/web/public/mirror/<sha256>.<ext> (not public/audio, which is git-ignored for local dev
 * files): it must be committed and deployed to be served. The copy is byte-identical (checked by SHA-256), and the
 * size is capped because free static hosts limit file size and bandwidth.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  AUDIO_HEAD_BYTES,
  MAX_MIRRORS,
  formatExt,
  formatMismatch,
  sha256Hex,
} from '@swarmplay/core';
import { readSeed } from '../seed-file';
import { ActionError, type DashCtx } from './actions';

export interface SiteMirrorOptions {
  /** The deployed site, e.g. https://swarmplay.vercel.app (env SITE_URL). */
  siteUrl: string | undefined;
  /** Largest file to copy, in bytes (env SITE_MIRROR_MAX_MB, default 10 MB). */
  maxBytes: number;
}

export const DEFAULT_SITE_MIRROR_MAX_BYTES = 10 * 1024 * 1024;

/** https only (phones refuse plain http), except a local dev server. */
export function cleanSiteUrl(raw: string | undefined): string {
  const v = (raw ?? '').trim().replace(/\/+$/, '');
  if (!v)
    throw new ActionError('Set SITE_URL (your deployed site, e.g. https://you.vercel.app) first.');
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    throw new ActionError(`SITE_URL is not a link: ${v}`);
  }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  if (u.protocol !== 'https:' && !(local && u.protocol === 'http:'))
    throw new ActionError('SITE_URL must be https (phones refuse plain http).');
  if (u.pathname !== '/' || u.search || u.hash)
    throw new ActionError('SITE_URL must be just the site address, with no path.');
  return u.origin;
}

export function siteMirrorOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): SiteMirrorOptions {
  const mb = Number(env.SITE_MIRROR_MAX_MB);
  return {
    siteUrl: env.SITE_URL,
    maxBytes: mb > 0 ? mb * 1024 * 1024 : DEFAULT_SITE_MIRROR_MAX_BYTES,
  };
}

export async function mirrorOnSite(
  ctx: DashCtx,
  sha256: string,
  opts: SiteMirrorOptions,
): Promise<{ url: string; file: string; mirrors: string[] }> {
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new ActionError('Not a SHA-256 hash.');
  const site = cleanSiteUrl(opts.siteUrl);
  const seed = readSeed(ctx.seedJson);
  const track = seed.tracks.find((t) => t.sha256 === sha256);
  if (!track) throw new ActionError('That song is not in seed.json.');

  const source = join(ctx.repoRoot, track.file);
  if (!existsSync(source))
    throw new ActionError(`The local file is missing (${track.file}); it is needed to copy it.`);
  const bytes = new Uint8Array(readFileSync(source));
  if (bytes.length > opts.maxBytes)
    throw new ActionError(
      `This file is ${(bytes.length / 1048576).toFixed(1)} MB; the site mirror limit is ` +
        `${(opts.maxBytes / 1048576).toFixed(0)} MB (SITE_MIRROR_MAX_MB). Free hosts limit file size and bandwidth.`,
    );
  if ((await sha256Hex(bytes)) !== sha256)
    throw new ActionError('The local file no longer matches the catalog hash; it was not copied.');
  const wrongFormat = formatMismatch(bytes.subarray(0, AUDIO_HEAD_BYTES), track.format);
  if (wrongFormat) throw new ActionError(wrongFormat);

  const name = `${sha256}.${formatExt(track.format)}`;
  const dir = join(ctx.repoRoot, 'apps', 'web', 'public', 'mirror');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  copyFileSync(source, file);

  const url = `${site}/mirror/${name}`;
  const mirrors = [...(track.mirrors ?? []).filter((m) => m !== url), url];
  if (url === track.webSeedUrl) mirrors.pop(); // already the primary
  if (mirrors.length > MAX_MIRRORS)
    throw new ActionError(`This song already has ${MAX_MIRRORS} mirrors; remove one first.`);
  if (mirrors.length) track.mirrors = mirrors;
  writeFileSync(ctx.seedJson, JSON.stringify(seed, null, 2) + '\n');
  await ctx.sign();
  return { url, file: file.slice(ctx.repoRoot.length + 1), mirrors };
}
