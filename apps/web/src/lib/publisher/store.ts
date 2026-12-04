'use client';
import { create } from 'zustand';
import {
  formatExt,
  formatMime,
  isHttpUrl,
  isValidSource,
  generateChannelKeys,
  signManifest,
  verifyManifest,
  type Manifest,
  type ManifestTrack,
  type SignedManifest,
  isSha256Hex,
} from '@swarmplay/core';
import { useCatalog } from '../catalog/store';
import { captureCoverFromFile } from '../music/cover-capture';
import { deleteCover } from '../music/covers';
import { idbDelete, idbGet, idbPut } from '../p2p/idb';
import { getServices } from '../p2p/services';
import { buildTorrent, prepareFile } from './build';
import type { OutFile } from './export';
import { checkAccess, commitFiles } from './github';

/**
 * The in-app Publish tool: everything the terminal's `catalog:publish` does, but in the browser.
 * It keeps the channel's signing key, settings and song list in this device's storage, hashes and packages
 * audio files, signs the catalog, and exports plain files you put on any host. There is still no server.
 */
export interface PubTrack {
  track: ManifestTrack;
  /** The audio file is stored in this browser (so it can be exported/re-packaged). Imported tracks have none. */
  hasFile: boolean;
  /** Already written out by a previous export (its audio is skipped next time unless "include all"). */
  exported: boolean;
  /** Shared with people on the same network (the nearby lobby) instead of being exported to a site. */
  nearby?: boolean;
  /** Also offered to the public swarm (strangers anywhere). Off by default: it is a separate, deliberate choice per song. */
  public?: boolean;
}

export interface PubConfig {
  name: string;
  description: string;
  reportUrl: string;
  /** Where the audio will be served from, e.g. https://yoursite.example/audio (no trailing slash). */
  webSeedBase: string;
}

export interface PubKeys {
  publicKey: string;
  privateKey: string;
}

export interface GithubConfig {
  repo: string;
  branch: string;
  pathPrefix: string;
  /** Keep the token in this browser's storage. Off by default: then it only lives in memory until you leave the page. */
  remember: boolean;
}

interface PublisherState {
  loaded: boolean;
  github: GithubConfig;
  /** Token in memory (and in storage only if `github.remember`). */
  githubToken: string;
  setGithub(patch: Partial<GithubConfig> & { token?: string }): Promise<void>;
  checkGithub(): Promise<void>;
  publishToGithub(
    includeAllAudio: boolean,
  ): Promise<{ commitUrl: string; summary: string; warnings: string[] }>;
  keys: PubKeys | null;
  config: PubConfig;
  tracks: PubTrack[];
  blocked: string[];
  lastSeq: number;
  /** Version counter and display name of the catalog we share on the nearby lobby. */
  nearbySeq: number;
  nearbyName: string;
  /** Version counter of the catalog we share on the public swarm. */
  publicSeq: number;
  load(): Promise<void>;
  ensureKeys(): Promise<PubKeys>;
  setNearbyName(name: string): Promise<void>;
  buildNearbyManifest(): Promise<SignedManifest | null>;
  /** Signed catalog of only the songs marked public (null until one ever was). An empty newer one retracts them. */
  buildPublicManifest(): Promise<SignedManifest | null>;
  setPublic(infohash: string, on: boolean): Promise<void>;
  /** Mark every song shared on Nearby as public (or not) in one go: the public swarm's single switch. */
  setPublicAll(on: boolean): Promise<void>;
  createKeys(): Promise<void>;
  importKeys(json: string): Promise<{ ok: boolean; message?: string }>;
  setConfig(patch: Partial<PubConfig>): Promise<void>;
  addTrack(
    file: File,
    meta: AddMeta,
    onStatus?: (s: string) => void,
    opts?: { nearby?: boolean; public?: boolean },
  ): Promise<{ ok: boolean; message?: string; alsoSharedBy?: number }>;
  removeTrack(infohash: string): Promise<void>;
  setBlocked(list: string[]): Promise<void>;
  importPublished(url: string): Promise<{ ok: boolean; message: string }>;
  buildExport(
    includeAllAudio: boolean,
  ): Promise<{ files: OutFile[]; summary: string; warnings: string[] }>;
  markExported(): Promise<void>;
}

export interface AddMeta {
  title: string;
  artist: string;
  album?: string;
  license: string;
  licenseUrl: string;
  sourceUrl: string;
  attested: boolean;
  /** Also keep a copy here and start seeding it right away. */
  seedNow: boolean;
}

const DEFAULT_GITHUB: GithubConfig = {
  repo: '',
  branch: 'main',
  pathPrefix: 'apps/web/public',
  remember: false,
};
const DEFAULT_CONFIG: PubConfig = { name: '', description: '', reportUrl: '', webSeedBase: '' };
const KEY_RE = /^[A-Za-z0-9_-]{43}$/;
const trimBase = (s: string) => s.trim().replace(/\/+$/, '');

export const usePublisher = create<PublisherState>((set, get) => {
  const save = async () => {
    const { config, tracks, blocked, lastSeq, nearbySeq, nearbyName, publicSeq } = get();
    await idbPut('publisher', 'state', {
      config,
      tracks,
      blocked,
      lastSeq,
      nearbySeq,
      nearbyName,
      publicSeq,
    });
  };

  return {
    loaded: false,
    github: DEFAULT_GITHUB,
    githubToken: '',
    keys: null,
    config: DEFAULT_CONFIG,
    tracks: [],
    blocked: [],
    lastSeq: 0,
    nearbySeq: 0,
    nearbyName: '',
    publicSeq: 0,

    async load() {
      if (get().loaded) return;
      const keys = (await idbGet<PubKeys>('publisher', 'keys').catch(() => undefined)) ?? null;
      const st = await idbGet<{
        config: PubConfig;
        tracks: PubTrack[];
        blocked: string[];
        lastSeq: number;
        nearbySeq?: number;
        nearbyName?: string;
        publicSeq?: number;
      }>('publisher', 'state').catch(() => undefined);
      const gh = await idbGet<{ cfg: GithubConfig; token?: string }>('publisher', 'github').catch(
        () => undefined,
      );
      set({
        loaded: true,
        github: { ...DEFAULT_GITHUB, ...(gh?.cfg ?? {}) },
        githubToken: gh?.cfg?.remember ? (gh.token ?? '') : '',
        keys,
        config: {
          ...DEFAULT_CONFIG,
          webSeedBase: `${location.origin}/audio`,
          ...(st?.config ?? {}),
        },
        tracks: st?.tracks ?? [],
        blocked: st?.blocked ?? [],
        lastSeq: st?.lastSeq ?? 0,
        nearbySeq: st?.nearbySeq ?? 0,
        nearbyName: st?.nearbyName ?? '',
        publicSeq: st?.publicSeq ?? 0,
      });
    },

    async ensureKeys() {
      const have = get().keys;
      if (have) return have;
      await get().createKeys();
      return get().keys as PubKeys;
    },

    async setNearbyName(name) {
      set({ nearbyName: name.slice(0, 40) });
      await save();
    },

    /** The signed catalog of the songs we share on the nearby lobby (null until we have shared something). */
    async buildNearbyManifest() {
      const { keys, tracks, nearbyName } = get();
      if (!keys) return null;
      const mine = tracks.filter((t) => t.nearby && t.hasFile);
      if (mine.length === 0 && get().nearbySeq === 0) return null;
      const seq = get().nearbySeq + 1; // a stopped sharing is published too (an empty, newer catalog), so peers drop the songs
      const manifest: Manifest = {
        v: 1,
        channel: { name: nearbyName.trim() || 'Someone nearby', publicKey: keys.publicKey },
        seq,
        updatedAt: new Date().toISOString(),
        // No web-seed or torrent URLs: these songs live only in the browsers that hold them.
        tracks: mine.map((t) => ({
          ...t.track,
          webSeedUrl: undefined,
          mirrors: undefined,
          torrentUrl: undefined,
        })),
        blocked: [],
      };
      set({ nearbySeq: seq });
      await save();
      return signManifest(manifest, keys.privateKey);
    },

    async buildPublicManifest() {
      const { keys, tracks, nearbyName } = get();
      if (!keys) return null;
      const mine = tracks.filter((t) => t.nearby && t.public && t.hasFile);
      if (mine.length === 0 && get().publicSeq === 0) return null;
      const seq = get().publicSeq + 1;
      const manifest: Manifest = {
        v: 1,
        channel: { name: nearbyName.trim() || 'A member', publicKey: keys.publicKey },
        seq,
        updatedAt: new Date().toISOString(),
        // Same as nearby: no URLs, these songs live only in the browsers that hold them.
        tracks: mine.map((t) => ({
          ...t.track,
          webSeedUrl: undefined,
          mirrors: undefined,
          torrentUrl: undefined,
        })),
        blocked: [],
      };
      set({ publicSeq: seq });
      await save();
      return signManifest(manifest, keys.privateKey);
    },

    async setPublicAll(on) {
      set({
        tracks: get().tracks.map((t) => (t.nearby ? { ...t, public: on || undefined } : t)),
      });
      await save();
    },

    async setPublic(infohash, on) {
      set({
        tracks: get().tracks.map((t) =>
          t.track.infohash === infohash && t.nearby ? { ...t, public: on || undefined } : t,
        ),
      });
      await save();
    },

    async createKeys() {
      const keys = await generateChannelKeys();
      await idbPut('publisher', 'keys', keys);
      set({ keys });
    },

    async importKeys(json) {
      try {
        const k = JSON.parse(json) as Partial<PubKeys>;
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
        const v = await verifyManifest(await signManifest(probe, k.privateKey), k.publicKey);
        if (!v.ok) return { ok: false, message: 'That private key does not match the public key.' };
        await idbPut('publisher', 'keys', { publicKey: k.publicKey, privateKey: k.privateKey });
        set({ keys: { publicKey: k.publicKey, privateKey: k.privateKey } });
        return { ok: true };
      } catch {
        return { ok: false, message: 'That is not a valid key file.' };
      }
    },

    async setGithub(patch) {
      const { token, ...cfg } = patch;
      const github = { ...get().github, ...cfg };
      const githubToken = token ?? get().githubToken;
      set({ github, githubToken });
      // The token is only written to storage when the user explicitly chose to remember it.
      await idbPut('publisher', 'github', {
        cfg: github,
        token: github.remember ? githubToken : undefined,
      });
    },

    async checkGithub() {
      const { github, githubToken } = get();
      await checkAccess({ ...github, token: githubToken });
    },

    async publishToGithub(includeAllAudio) {
      const { github, githubToken } = get();
      // Check access first, so a bad token fails fast instead of after hashing and packaging everything.
      await checkAccess({ ...github, token: githubToken });
      const { files, summary, warnings } = await get().buildExport(includeAllAudio);
      const { commitUrl } = await commitFiles(
        { ...github, token: githubToken },
        files,
        `Update catalog (${get().tracks.length} songs)`,
      );
      await get().markExported();
      return { commitUrl, summary, warnings };
    },

    async setConfig(patch) {
      set({ config: { ...get().config, ...patch } });
      await save();
    },

    async addTrack(file, meta, onStatus, opts) {
      const title = meta.title.trim();
      const artist = meta.artist.trim();
      if (!title || !artist) return { ok: false, message: 'Title and artist are required.' };
      if (!meta.attested)
        return { ok: false, message: 'Confirm that you have the right to share this file.' };
      if (!isHttpUrl(meta.licenseUrl) || !isValidSource(meta.sourceUrl.trim()))
        return {
          ok: false,
          message:
            'The license link and the source must be http(s) addresses (or marked as your own work).',
        };
      try {
        const p = await prepareFile(file, onStatus);
        captureCoverFromFile(file, p.sha256); // the picture is in the file you picked (the converted copy drops it)
        if (
          get().tracks.some((t) => t.track.infohash === p.infohash || t.track.sha256 === p.sha256)
        )
          return { ok: false, message: 'That song is already in your catalog.' };
        // Someone may already be sharing exactly this file (same bytes, same infohash): the catalog shows one row either
        // way, and your copy makes you one more replica. Say so, instead of silently adding a duplicate.
        const alsoSharedBy = useCatalog.getState().sharers[p.infohash] ?? 0;
        const track: ManifestTrack = {
          title,
          artist,
          album: meta.album?.trim() || undefined,
          durationS: p.durationS,
          infohash: p.infohash,
          sha256: p.sha256,
          sizeBytes: p.bytes.length,
          format: p.format,
          bitrateKbps: Math.round((p.bytes.length * 8) / p.durationS / 1000),
          license: meta.license,
          licenseUrl: meta.licenseUrl.trim(),
          sourceUrl: meta.sourceUrl.trim(),
        };
        // Songs shared nearby/publicly live in the cache (CacheManager), so a second copy would only double the
        // storage. Only songs meant for a hosted catalog need the packaged file kept for export. Stored as bytes, not a
        // Blob, because Safari often fails to store Blobs in IndexedDB.
        if (!opts?.nearby)
          await idbPut('publisher_files', p.sha256, {
            type: formatMime(p.format),
            bytes: p.bytes.slice().buffer,
          });
        set({
          tracks: [
            ...get().tracks,
            {
              track,
              hasFile: true,
              exported: false,
              nearby: opts?.nearby,
              public: opts?.public && opts?.nearby ? true : undefined,
            },
          ],
        });
        await save();
        if (meta.seedNow || opts?.nearby) {
          // The publisher is the first replica: keep a copy and start sharing it (through CacheManager).
          const base = trimBase(get().config.webSeedBase);
          // Nearby songs have no hosted copy, so their torrent has no web seed either.
          const { torrent } = await buildTorrent(
            p.bytes,
            p.sha256,
            p.format,
            opts?.nearby ? undefined : `${base}/${p.sha256}.${formatExt(p.format)}`,
          );
          await idbPut('torrents', p.infohash, torrent);
          const svc = await getServices();
          await svc.storeLocal(
            {
              ...toCatalog(track),
              webSeedUrl: `${base}/${p.sha256}.${formatExt(p.format)}`,
              torrentUrl: null,
            },
            p.bytes,
          );
        }
        return { ok: true, alsoSharedBy };
      } catch (e) {
        return { ok: false, message: e instanceof Error ? e.message : 'Could not add that file.' };
      }
    },

    async removeTrack(infohash) {
      const t = get().tracks.find((x) => x.track.infohash === infohash);
      if (!t) return;
      if (t.hasFile) await idbDelete('publisher_files', t.track.sha256).catch(() => undefined);
      await deleteCover(t.track.sha256);
      if (t.nearby) {
        // Stop sharing it: no longer seeded, and no longer kept in this device's cache.
        const svc = await getServices();
        await svc.seeding.unseed(t.track.infohash);
        await svc.cache.remove(t.track.infohash);
      }
      set({ tracks: get().tracks.filter((x) => x.track.infohash !== infohash) });
      await save();
    },

    async setBlocked(list) {
      set({ blocked: [...new Set(list.map((h) => h.trim().toLowerCase()).filter(isSha256Hex))] });
      await save();
    },

    /** Continue editing a catalog you already published: load it, check it is signed by YOUR key, keep its songs. */
    async importPublished(url) {
      const keys = get().keys;
      if (!keys) return { ok: false, message: 'Create or import your key first.' };
      try {
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) return { ok: false, message: `Could not fetch it (HTTP ${res.status}).` };
        const raw = (await res.json()) as SignedManifest;
        const v = await verifyManifest(raw, keys.publicKey);
        if (!v.ok) return { ok: false, message: v.error.message };
        const have = new Set(get().tracks.map((t) => t.track.infohash));
        const added: PubTrack[] = [];
        for (const t of v.value.tracks) {
          if (have.has(t.infohash)) continue;
          added.push({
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
          });
        }
        set({
          tracks: [...get().tracks, ...added],
          blocked: [...new Set([...get().blocked, ...v.value.blocked])],
          lastSeq: Math.max(get().lastSeq, v.value.manifest.seq),
        });
        await save();
        return { ok: true, message: `Loaded ${added.length} songs from your published catalog.` };
      } catch {
        return { ok: false, message: 'Could not read that address as a catalog.' };
      }
    },

    async buildExport(includeAllAudio) {
      const { keys, config, blocked, lastSeq } = get();
      const tracks = get().tracks.filter((t) => !t.nearby); // nearby songs are not part of a hosted catalog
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
          const stored = await idbGet<Blob | { type: string; bytes: ArrayBuffer }>(
            'publisher_files',
            t.sha256,
          );
          if (!stored)
            throw new Error(
              `The audio file for "${t.title}" is missing from this browser. Remove it and add it again.`,
            );
          const bytes = new Uint8Array(
            stored instanceof Blob ? await stored.arrayBuffer() : stored.bytes,
          );
          // Re-package with the CURRENT hosting address so the web seed URL inside the torrent is right.
          const file = `${t.sha256}.${formatExt(t.format)}`;
          const { torrent } = await buildTorrent(bytes, t.sha256, t.format, `${base}/${file}`);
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

      const seq = Math.max(Math.floor(Date.now() / 1000), lastSeq + 1); // always newer than anything published before
      const manifest: Manifest = {
        v: 1,
        channel: {
          name: config.name.trim(),
          publicKey: keys.publicKey,
          description: config.description.trim() || undefined,
          reportUrl: config.reportUrl.trim() || undefined,
        },
        seq,
        updatedAt: new Date().toISOString(),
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
      set({ lastSeq: seq });
      await save();
      return {
        files,
        summary: `${check.value.tracks.length} songs, ${check.value.blocked.size} blocked hashes, ${files.length} files`,
        warnings: check.value.warnings,
      };
    },

    async markExported() {
      set({ tracks: get().tracks.map((t) => ({ ...t, exported: true })) });
      await save();
    },
  };
});

const toCatalog = (t: ManifestTrack) => ({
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
  uploaderId: null,
  status: 'active' as const,
  playCount: 0,
});
