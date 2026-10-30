/**
 * Publisher tooling for a catalog channel (the database-free catalog).
 *   pnpm catalog:keygen   create the channel's Ed25519 key pair (private half stays out of git)
 *   pnpm catalog:sign     turn catalog/seed.json (after catalog:build) into a SIGNED manifest the web app serves
 *
 * The private key signs; devices only ever hold the public key, pinned when a user subscribes.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  generateChannelKeys,
  signManifest,
  verifyManifest,
  type Manifest,
  type ManifestTrack,
} from '@swarmplay/core';
import { loadConfig } from './config';
import { readSeed } from './seed-file';

const cfg = loadConfig();
const keyFile = process.env.CHANNEL_KEY_FILE ?? join(cfg.repoRoot, 'catalog', 'channel.key.json');
const channelFile = join(cfg.repoRoot, 'catalog', 'channel.json');
const blockedFile = join(cfg.repoRoot, 'catalog', 'blocked.json');
const outDir =
  process.env.CATALOG_OUT_DIR ?? join(cfg.repoRoot, 'apps', 'web', 'public', 'catalog');

interface ChannelConfig {
  name: string;
  description?: string;
  reportUrl?: string;
}

const readJson = <T>(p: string, fallback: T): T =>
  existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as T) : fallback;

async function keygen(): Promise<void> {
  if (existsSync(keyFile))
    throw new Error(
      `${keyFile} already exists. Delete it only if you really want a NEW channel identity (subscribers pin the old key).`,
    );
  const keys = await generateChannelKeys();
  mkdirSync(dirname(keyFile), { recursive: true });
  writeFileSync(keyFile, JSON.stringify(keys, null, 2) + '\n', { mode: 0o600 });
  console.log(
    `wrote ${keyFile} (keep it private; it is git-ignored)\npublic key: ${keys.publicKey}`,
  );
}

async function sign(): Promise<void> {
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

  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'default.json'), JSON.stringify(signed) + '\n');
  writeFileSync(
    join(outDir, 'channel.json'),
    JSON.stringify({
      name: channel.name,
      publicKey: keys.publicKey,
      manifestUrl: '/catalog/default.json',
    }) + '\n',
  );
  console.log(
    `signed ${check.value.tracks.length} tracks, ${check.value.blocked.size} blocked hashes -> ${outDir}/default.json`,
  );
}

const cmd = process.argv[2];
(cmd === 'keygen'
  ? keygen()
  : cmd === 'sign'
    ? sign()
    : Promise.reject(new Error('usage: channel.ts keygen|sign'))
).catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
