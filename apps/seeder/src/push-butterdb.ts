/**
 * `pnpm catalog:push-butterdb`: upload the channel's songs + .torrent files to the shared ButterDB bucket,
 * point the catalog at them, then re-sign it. Publisher-side only (docs/cloud-storage-butterdb.md).
 *
 * Config (outside the repo, never committed): ~/.swarmplay/butterdb.json, mode 0600
 *   { "endpoint": "http://127.0.0.1:9000", "publicUrl": "https://mac.tailnet.ts.net",
 *     "bucket": "swarmplay-music", "region": "us-east-1", "accessKeyId": "...", "secretAccessKey": "..." }
 * `endpoint` is where THIS machine reaches the S3 API; `publicUrl` is what listeners use (must be https).
 *
 * Objects are named <sha256>.<ext>: content-addressed, so re-running skips what is already stored
 * and a changed file can never overwrite an old one.
 */
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, extname, join } from 'node:path';
import parseTorrent from 'parse-torrent';
import {
  AUDIO_HEAD_BYTES,
  S3Client,
  formatMismatch,
  sha256Hex,
  webSeedUrls,
} from '@swarmplay/core';
import { makeTorrent } from './build-catalog';
import { signCatalog } from './catalog-sign';
import { loadConfig } from './config';
import { readSeed, type SeedTrack } from './seed-file';
import { isMain } from './is-main';

export interface ButterConfig {
  endpoint: string;
  publicUrl: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}

const CONFIG_PATH = process.env.BUTTERDB_CONFIG ?? join(homedir(), '.swarmplay', 'butterdb.json');

/** Validate the config file; throws a short, actionable message. */
export function parseButterConfig(raw: unknown): ButterConfig {
  const o = (raw ?? {}) as Record<string, unknown>;
  const str = (k: string): string => {
    const v = o[k];
    if (typeof v !== 'string' || !v.trim()) throw new Error(`${CONFIG_PATH}: "${k}" is missing`);
    return v.trim();
  };
  const publicUrl = str('publicUrl').replace(/\/+$/, '');
  // The phone app refuses non-https song links and browsers block mixed content, so fail early.
  if (
    !/^https:\/\//.test(publicUrl) &&
    !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(publicUrl)
  )
    throw new Error(
      `${CONFIG_PATH}: "publicUrl" must be https:// (use Tailscale Funnel or a tunnel)`,
    );
  return {
    endpoint: str('endpoint').replace(/\/+$/, ''),
    publicUrl,
    bucket: str('bucket'),
    region: typeof o.region === 'string' && o.region ? o.region : 'us-east-1',
    accessKeyId: str('accessKeyId'),
    secretAccessKey: str('secretAccessKey'),
  };
}

export function loadButterConfig(): ButterConfig {
  if (!existsSync(CONFIG_PATH))
    throw new Error(`No ${CONFIG_PATH}. See docs/guide/cloud-storage.md for the one-time setup.`);
  if (statSync(CONFIG_PATH).mode & 0o077)
    throw new Error(`${CONFIG_PATH} holds a secret key: run  chmod 600 ${CONFIG_PATH}`);
  return parseButterConfig(JSON.parse(readFileSync(CONFIG_PATH, 'utf8')));
}

const MIME: Record<string, string> = {
  '.m4a': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.aac': 'audio/aac',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.flac': 'audio/flac',
  '.wav': 'audio/wav',
};

/** Store `bytes` under `key` unless it is already there with the same size. Returns true if uploaded. */
async function putIfMissing(
  s3: S3Client,
  bucket: string,
  key: string,
  bytes: Uint8Array,
  type: string,
): Promise<boolean> {
  const head = await s3.headObject(bucket, key);
  if (head && head.size === bytes.length) return false;
  await s3.putObject(bucket, key, bytes, type);
  return true;
}

export async function pushTrack(
  s3: S3Client,
  b: ButterConfig,
  t: SeedTrack,
  filePath: string,
  trackers: string[],
): Promise<{ uploaded: boolean; audioKey: string }> {
  const bytes = new Uint8Array(readFileSync(filePath));
  // Never upload bytes whose real format differs from the catalog entry (e.g. WAV listed as FLAC).
  const wrongFormat = formatMismatch(bytes.subarray(0, AUDIO_HEAD_BYTES), t.format);
  if (wrongFormat) throw new Error(`${t.slug}: ${wrongFormat}`);
  const sha = await sha256Hex(bytes);
  const ext = extname(filePath).toLowerCase();
  const audioKey = `${sha}${ext}`;
  const base = `${b.publicUrl}/${b.bucket}`;
  const webSeedUrl = `${base}/${audioKey}`;

  // Rebuild the .torrent so its BEP-19 web seed points at the shared store. The infohash covers only the
  // file's pieces, so it must not change; if it does, something is badly wrong.
  const torrent = await makeTorrent(filePath, {
    trackers,
    webSeedUrls: webSeedUrls({ webSeedUrl, mirrors: t.mirrors }),
  });
  const parsed = await parseTorrent(torrent);
  if (t.infohash && parsed.infoHash !== t.infohash)
    throw new Error(
      `${t.slug}: infohash changed (${t.infohash} -> ${parsed.infoHash}); run catalog:build`,
    );

  const a = await putIfMissing(
    s3,
    b.bucket,
    audioKey,
    bytes,
    MIME[ext] ?? 'application/octet-stream',
  );
  const torrentKey = `${audioKey}.torrent`;
  const tt = await putIfMissing(s3, b.bucket, torrentKey, torrent, 'application/x-bittorrent');

  t.sha256 = sha;
  t.sizeBytes = bytes.length;
  t.infohash = parsed.infoHash;
  t.webSeedUrl = webSeedUrl;
  t.torrentUrl = `${base}/${torrentKey}`;
  return { uploaded: a || tt, audioKey };
}

export const butterClient = (b: ButterConfig): S3Client =>
  new S3Client({
    endpoint: b.endpoint,
    region: b.region,
    accessKeyId: b.accessKeyId,
    secretAccessKey: b.secretAccessKey,
  });

async function main(): Promise<void> {
  const cfg = loadConfig();
  const b = loadButterConfig();
  const s3 = butterClient(b);
  const seed = readSeed(cfg.seedJson);
  if (seed.tracks.length === 0) throw new Error('catalog/seed.json has no tracks yet.');

  for (const t of seed.tracks) {
    if (!t.license || !t.sourceUrl)
      throw new Error(`${t.slug}: no license/source; refusing to upload (rule 1)`);
    const { uploaded, audioKey } = await pushTrack(
      s3,
      b,
      t,
      join(cfg.repoRoot, t.file),
      cfg.trackers,
    );
    console.log(`${uploaded ? 'uploaded' : 'already stored'}  ${basename(t.file)} -> ${audioKey}`);
  }
  writeFileSync(cfg.seedJson, JSON.stringify(seed, null, 2) + '\n');
  console.log('re-signing the catalog...');
  await signCatalog();
}

if (isMain(import.meta.url)) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
