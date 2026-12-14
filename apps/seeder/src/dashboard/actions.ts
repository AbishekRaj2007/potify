/**
 * What the dashboard can do. Every path that stores or publishes a song goes through the same checks as
 * `pnpm catalog:push-butterdb`: license and source required (rule 1), blocked hashes refused (rule 5),
 * content-addressed object names, infohash never changes. Dependencies are injected so tests need no network.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  ALLOWED_LICENSES,
  LICENSE_URL,
  SELF_SOURCE,
  AUDIO_HEAD_BYTES,
  formatMismatch,
  isHttpUrl,
  sha256Hex,
  type AllowedLicense,
  type AudioFormat,
  type S3Client,
} from '@swarmplay/core';
import { pushTrack, type ButterConfig } from '../push-butterdb';
import { readSeed, type SeedTrack } from '../seed-file';

export interface DashCtx {
  s3: S3Client;
  b: ButterConfig;
  seedJson: string;
  audioDir: string; // catalog/audio
  repoRoot: string;
  blockedFile: string;
  trackers: string[];
  sign: () => Promise<{ tracks: number; blocked: number }>;
  /** Loudness of a saved file (LUFS) or null; omitted = not measured. The server uses ffmpeg (loudness-file.ts). */
  measureLoudness?: (file: string) => Promise<number | null>;
}

export class ActionError extends Error {}

export const FORMAT_BY_EXT: Record<string, AudioFormat> = {
  '.m4a': 'aac',
  '.mp3': 'mp3',
  '.flac': 'flac',
  '.ogg': 'opus',
};

export interface NewSong {
  fileName: string;
  title: string;
  artist: string;
  album?: string;
  durationS: number;
  bitrateKbps: number;
  license: string;
  licenseUrl?: string;
  /** The track's own page. May be empty only when `ownWork` is confirmed. */
  sourceUrl?: string;
  /** The publisher confirms this is their own work and they hold the rights (no source page to link). */
  ownWork?: boolean;
}

const slugify = (s: string): string =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'song';

const readBlocked = (path: string): string[] =>
  existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as string[]) : [];

/** Throws ActionError with a short, actionable message; returns the cleaned entry fields. */
export function validateNewSong(m: NewSong): {
  format: AudioFormat;
  ext: string;
  licenseUrl: string;
  sourceUrl: string;
} {
  const ext = extname(m.fileName).toLowerCase();
  const format = FORMAT_BY_EXT[ext];
  if (!format) throw new ActionError('Use an .m4a, .mp3, .flac or .ogg file.');
  if (!m.title.trim() || !m.artist.trim()) throw new ActionError('Title and artist are required.');
  if (!(ALLOWED_LICENSES as readonly string[]).includes(m.license))
    throw new ActionError(`License must be one of: ${ALLOWED_LICENSES.join(', ')}.`);
  const licenseUrl = m.licenseUrl?.trim() || LICENSE_URL[m.license as AllowedLicense];
  if (!licenseUrl || !isHttpUrl(licenseUrl))
    throw new ActionError('A license link (http/https) is required.');
  // Rule 1: every song records where it came from. No page to link = the publisher states it is their own work.
  const given = m.sourceUrl?.trim() ?? '';
  let sourceUrl: string;
  if (given) {
    if (!isHttpUrl(given)) throw new ActionError('The source link must be an http/https address.');
    sourceUrl = given;
  } else if (m.ownWork) sourceUrl = SELF_SOURCE;
  else
    throw new ActionError(
      'Add a source link, or tick "This is my own work" to publish without one.',
    );
  if (!(m.durationS > 0) || !(m.bitrateKbps > 0))
    throw new ActionError('Duration and bitrate must be positive numbers.');
  return { format, ext, licenseUrl, sourceUrl };
}

export async function addSong(
  ctx: DashCtx,
  m: NewSong,
  bytes: Uint8Array,
): Promise<{ slug: string; sha256: string; uploaded: boolean }> {
  const { format, ext, licenseUrl, sourceUrl } = validateNewSong(m);
  if (bytes.length === 0) throw new ActionError('The file is empty.');
  // The bytes must really be the format the file name claims, or listeners get a lying type (Safari refuses it).
  const wrongFormat = formatMismatch(bytes.subarray(0, AUDIO_HEAD_BYTES), format);
  if (wrongFormat) throw new ActionError(wrongFormat);
  const sha = await sha256Hex(bytes);
  if (readBlocked(ctx.blockedFile).includes(sha))
    throw new ActionError('This file is on the blocklist and will not be stored.');

  const seed = existsSync(ctx.seedJson) ? readSeed(ctx.seedJson) : { version: 1, tracks: [] };
  if (seed.tracks.some((t) => t.sha256 === sha))
    throw new ActionError('This song is already in the catalog.');

  let slug = slugify(`${m.artist}-${m.title}`);
  const taken = new Set(seed.tracks.map((t) => t.slug));
  for (let n = 2; taken.has(slug); n++) slug = `${slugify(`${m.artist}-${m.title}`)}-${n}`;

  mkdirSync(ctx.audioDir, { recursive: true });
  const file = join(ctx.audioDir, `${slug}${ext}`);
  writeFileSync(file, bytes);

  const track: SeedTrack = {
    id: randomUUID(),
    slug,
    title: m.title.trim(),
    artist: m.artist.trim(),
    ...(m.album?.trim() ? { album: m.album.trim() } : {}),
    durationS: Math.round(m.durationS),
    format,
    bitrateKbps: Math.round(m.bitrateKbps),
    license: m.license,
    licenseUrl,
    sourceUrl,
    file: file.startsWith(ctx.repoRoot) ? file.slice(ctx.repoRoot.length + 1) : file,
    infohash: null,
    sha256: null,
    sizeBytes: null,
    torrentUrl: null,
    webSeedUrl: null,
  };
  const lufs = (await ctx.measureLoudness?.(file)) ?? null;
  if (lufs !== null) track.loudnessLufs = lufs;
  const { uploaded } = await pushTrack(ctx.s3, ctx.b, track, file, ctx.trackers);
  seed.tracks.push(track);
  writeFileSync(ctx.seedJson, JSON.stringify(seed, null, 2) + '\n');
  await ctx.sign();
  return { slug, sha256: sha, uploaded };
}

/**
 * Take a song down. The blocklist is the real takedown (every device drops it on its next catalog update);
 * deleting from the bucket is optional and needs a key with delete permission.
 */
export async function blockSong(
  ctx: DashCtx,
  sha256: string,
  deleteFromBucket: boolean,
): Promise<{ blocked: true; deleted: string[] }> {
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new ActionError('Not a SHA-256 hash.');
  const list = readBlocked(ctx.blockedFile);
  if (!list.includes(sha256)) {
    list.push(sha256);
    writeFileSync(ctx.blockedFile, JSON.stringify(list, null, 2) + '\n');
  }
  await ctx.sign();
  const deleted: string[] = [];
  if (deleteFromBucket) {
    const objects = await ctx.s3.listObjects(ctx.b.bucket);
    for (const o of objects.filter((x) => x.key.startsWith(`${sha256}.`))) {
      await ctx.s3.deleteObject(ctx.b.bucket, o.key);
      deleted.push(o.key);
    }
  }
  return { blocked: true, deleted };
}
