/**
 * Sign catalog/seed.json into the manifest the web app serves. Shared by `pnpm catalog:sign`, the ButterDB push
 * command and the local dashboard, so there is exactly one signing path.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { signManifest, verifyManifest, type Manifest, type ManifestTrack } from '@swarmplay/core';
import { loadConfig } from './config';
import { readSeed } from './seed-file';

const cfg = loadConfig();
export const keyFile =
  process.env.CHANNEL_KEY_FILE ?? join(cfg.repoRoot, 'catalog', 'channel.key.json');
const channelFile = join(cfg.repoRoot, 'catalog', 'channel.json');
export const blockedFile = join(cfg.repoRoot, 'catalog', 'blocked.json');
export const catalogOutDir =
  process.env.CATALOG_OUT_DIR ?? join(cfg.repoRoot, 'apps', 'web', 'public', 'catalog');

interface ChannelConfig {
  name: string;
  description?: string;
  reportUrl?: string;
}

export const readJson = <T>(p: string, fallback: T): T =>
  existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as T) : fallback;

export async function signCatalog(): Promise<{ tracks: number; blocked: number }> {
  if (!existsSync(keyFile)) throw new Error('No channel key yet. Run `pnpm catalog:keygen` first.');
  const keys = JSON.parse(readFileSync(keyFile, 'utf8')) as {
    publicKey: string;
    privateKey: string;
  };
  const channel = readJson<ChannelConfig>(channelFile, { name: 'My channel' });
  const blocked = readJson<string[]>(blockedFile, []);

  const tracks: ManifestTrack[] = [];
  for (const t of readSeed(cfg.seedJson).tracks) {
    if (!t.infohash || !t.sha256 || !t.sizeBytes) {
      console.warn(`skipping "${t.title}": run \`pnpm catalog:build\` first (no hashes yet)`);
      continue;
    }
    tracks.push({
      title: t.title,
      artist: t.artist,
      album: t.album,
      durationS: t.durationS,
      infohash: t.infohash,
      sha256: t.sha256,
      sizeBytes: t.sizeBytes,
      format: t.format,
      bitrateKbps: t.bitrateKbps,
      license: t.license,
      licenseUrl: t.licenseUrl,
      sourceUrl: t.sourceUrl,
      webSeedUrl: t.webSeedUrl ?? undefined,
      // Signed with the rest of the entry; verifyManifest drops the entry if the list is malformed.
      ...(t.mirrors?.length ? { mirrors: t.mirrors } : {}),
      ...(typeof t.loudnessLufs === 'number' ? { loudnessLufs: t.loudnessLufs } : {}),
      torrentUrl: t.torrentUrl ?? undefined,
    });
  }

  const manifest: Manifest = {
    v: 1,
    channel: {
      name: channel.name,
      publicKey: keys.publicKey,
      description: channel.description,
      reportUrl: channel.reportUrl,
    },
    // Unix seconds: monotonic across runs without keeping any state, which is what anti-rollback needs.
    seq: Math.floor(Date.now() / 1000),
    updatedAt: new Date().toISOString(),
    tracks,
    blocked,
  };
  const signed = await signManifest(manifest, keys.privateKey);

  // Never publish something our own verifier would reject.
  const check = await verifyManifest(JSON.parse(JSON.stringify(signed)), keys.publicKey);
  if (!check.ok) throw new Error(`self-check failed: ${check.error.message}`);
  for (const w of check.value.warnings) console.warn(`dropped: ${w}`);

  mkdirSync(catalogOutDir, { recursive: true });
  writeFileSync(join(catalogOutDir, 'default.json'), JSON.stringify(signed) + '\n');
  writeFileSync(
    join(catalogOutDir, 'channel.json'),
    JSON.stringify({
      name: channel.name,
      publicKey: keys.publicKey,
      manifestUrl: '/catalog/default.json',
    }) + '\n',
  );
  console.log(
    `signed ${check.value.tracks.length} tracks, ${check.value.blocked.size} blocked hashes -> ${catalogOutDir}/default.json`,
  );
  return { tracks: check.value.tracks.length, blocked: check.value.blocked.size };
}
