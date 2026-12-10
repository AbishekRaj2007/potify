import {
  formatExt,
  signManifest,
  verifyManifest,
  type AudioFormat,
  type Manifest,
  type ManifestTrack,
  type SignedManifest,
  type CatalogTrack,
} from '@swarmplay/core';
import type { OutFile } from './export';
import type { PubConfig, PubKeys, PubTrack } from './types';

/**
 * Building and signing catalogs for the in-app Publish tool. Kept out of the Zustand store so the logic is plain
 * functions with their inputs passed in (storage and torrent packaging are injected), which makes it testable
 * without a browser.
 */

const KEY_RE = /^[A-Za-z0-9_-]{43}$/;
export const trimBase = (s: string) => s.trim().replace(/\/+$/, '');

/**
 * A catalog of songs that live only in browsers (Nearby, public swarm): no web-seed, mirror or torrent URLs.
 * An empty one is still signed and shared when sharing stops, so peers drop the songs.
 */
export function peerOnlyManifest(
  keys: PubKeys,
  name: string,
  seq: number,
  tracks: readonly PubTrack[],
  now = new Date(),
): Promise<SignedManifest> {
  const manifest: Manifest = {
    v: 1,
    channel: { name, publicKey: keys.publicKey },
    seq,
    updatedAt: now.toISOString(),
    tracks: tracks.map((t) => ({
      ...t.track,
      webSeedUrl: undefined,
      mirrors: undefined,
      torrentUrl: undefined,
    })),
    blocked: [],
  };
  return signManifest(manifest, keys.privateKey);
}

/** Check a pasted channel.key.json: right shape, and the private key really signs for the public key. */
export async function checkKeyPair(
  json: string,
): Promise<{ ok: true; keys: PubKeys } | { ok: false; message: string }> {
  let k: Partial<PubKeys>;
  try {
    k = JSON.parse(json) as Partial<PubKeys>;
  } catch {
    return { ok: false, message: 'That is not a valid key file.' };
  }
  if (
    typeof k.publicKey !== 'string' ||
    typeof k.privateKey !== 'string' ||
    !KEY_RE.test(k.publicKey)
  )
    return {
      ok: false,
      message: 'Expected the contents of channel.key.json ({ publicKey, privateKey }).',
    };
  // Prove the pair matches by signing and verifying a tiny manifest.
  const probe: Manifest = {
    v: 1,
    channel: { name: 'probe', publicKey: k.publicKey },
    seq: 0,
    updatedAt: '',
    tracks: [],
    blocked: [],
  };
  try {
    const v = await verifyManifest(await signManifest(probe, k.privateKey), k.publicKey);
    if (!v.ok) return { ok: false, message: 'That private key does not match the public key.' };
  } catch {
    return { ok: false, message: 'That is not a valid key file.' };
  }
  return { ok: true, keys: { publicKey: k.publicKey, privateKey: k.privateKey } };
}

/** A song from a catalog you published before, as an editable entry (its audio is not in this browser). */
export function importedTrack(t: CatalogTrack): PubTrack {
  return {
    track: {
      title: t.title,
      artist: t.artist,
      album: t.album ?? undefined,
      durationS: t.durationS,
      infohash: t.infohash,
      sha256: t.sha256,
      sizeBytes: t.sizeBytes,
      format: t.format,
      bitrateKbps: t.bitrateKbps,
      license: t.license,
      licenseUrl: t.licenseUrl ?? '',
      sourceUrl: t.sourceUrl ?? '',
      webSeedUrl: t.webSeedUrl ?? undefined,
      // Keep the signed mirrors when an existing catalog is re-published from this page.
      ...(t.mirrors?.length ? { mirrors: t.mirrors } : {}),
      torrentUrl: t.torrentUrl ?? undefined,
    },
    hasFile: false,
    exported: true,
  };
}

export interface HostedExportInput {
  keys: PubKeys | null;
  config: PubConfig;
  blocked: string[];
  lastSeq: number;
  tracks: readonly PubTrack[];
  includeAllAudio: boolean;
  /** The packaged audio stored in this browser, by sha256 (undefined if missing). */
  loadFile(sha256: string): Promise<Uint8Array | undefined>;
  /** Build the .torrent for a file, with `webSeedUrl` inside it. */
  pack(
    bytes: Uint8Array,
    sha256: string,
    format: AudioFormat,
    webSeedUrl: string,
  ): Promise<Uint8Array>;
  now?: Date;
}

/**
 * Everything a host needs for the channel: the signed default.json, channel.json, a .torrent per song and the audio
 * files not exported before. The result is checked with our own verifier before it is returned.
 */
export async function buildHostedExport(
  input: HostedExportInput,
): Promise<{ files: OutFile[]; seq: number; summary: string; warnings: string[] }> {
  const { keys, config, blocked, lastSeq, includeAllAudio } = input;
  const now = input.now ?? new Date();
  const tracks = input.tracks.filter((t) => !t.nearby); // nearby songs are not part of a hosted catalog
  if (!keys) throw new Error('Create or import your key first.');
  if (!config.name.trim()) throw new Error('Give your channel a name first.');
  const base = trimBase(config.webSeedBase);
  if (!/^https?:\/\//.test(base))
    throw new Error('Set the address your audio will be served from (https://…/audio).');
  const siteBase = base.replace(/\/audio$/, '');

  const files: OutFile[] = [];
  const manifestTracks: ManifestTrack[] = [];
  for (const pt of tracks) {
    let t = pt.track;
    if (pt.hasFile) {
      const bytes = await input.loadFile(t.sha256);
      if (!bytes)
        throw new Error(
          `The audio file for "${t.title}" is missing from this browser. Remove it and add it again.`,
        );
      // Re-package with the CURRENT hosting address so the web seed URL inside the torrent is right.
      const file = `${t.sha256}.${formatExt(t.format)}`;
      const torrent = await input.pack(bytes, t.sha256, t.format, `${base}/${file}`);
      t = {
        ...t,
        webSeedUrl: `${base}/${file}`,
        torrentUrl: `${siteBase}/torrents/${file}.torrent`,
      };
      files.push({ path: `torrents/${file}.torrent`, data: torrent });
      if (!pt.exported || includeAllAudio) files.push({ path: `audio/${file}`, data: bytes });
    }
    manifestTracks.push(t);
  }

  const seq = Math.max(Math.floor(now.getTime() / 1000), lastSeq + 1); // always newer than anything published before
  const manifest: Manifest = {
    v: 1,
    channel: {
      name: config.name.trim(),
      publicKey: keys.publicKey,
      description: config.description.trim() || undefined,
      reportUrl: config.reportUrl.trim() || undefined,
    },
    seq,
    updatedAt: now.toISOString(),
    tracks: manifestTracks,
    blocked,
  };
  const signed = await signManifest(manifest, keys.privateKey);
  // Never export something our own verifier would reject (e.g. an entry missing its license).
  const check = await verifyManifest(JSON.parse(JSON.stringify(signed)), keys.publicKey);
  if (!check.ok) throw new Error(`Self-check failed: ${check.error.message}`);

  files.unshift(
    { path: 'catalog/default.json', data: JSON.stringify(signed) + '\n' },
    {
      path: 'catalog/channel.json',
      data:
        JSON.stringify({
          name: manifest.channel.name,
          publicKey: keys.publicKey,
          manifestUrl: '/catalog/default.json',
        }) + '\n',
    },
  );
  return {
    files,
    seq,
    summary: `${check.value.tracks.length} songs, ${check.value.blocked.size} blocked hashes, ${files.length} files`,
    warnings: check.value.warnings,
  };
}

/** A just-added song as a playable catalog entry for this device's own cache (it has no hosted copy yet). */
export const toCatalog = (t: ManifestTrack) => ({
  id: t.infohash,
  title: t.title,
  artist: t.artist,
  album: t.album ?? null,
  durationS: t.durationS,
  infohash: t.infohash,
  sha256: t.sha256,
  sizeBytes: t.sizeBytes,
  format: t.format,
  bitrateKbps: t.bitrateKbps,
  license: t.license,
  licenseUrl: t.licenseUrl,
  sourceUrl: t.sourceUrl,
  coverUrl: null,
  webSeedUrl: null,
  torrentUrl: null,
  ...(t.loudnessLufs !== undefined ? { loudnessLufs: t.loudnessLufs } : {}),
  uploaderId: null,
  status: 'active' as const,
  playCount: 0,
});
