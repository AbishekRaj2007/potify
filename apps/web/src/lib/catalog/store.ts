'use client';
import { create } from 'zustand';
import {
  PUBLIC_LIMITS,
  collapseListings,
  verifyManifest,
  type CatalogTrack,
  type ChannelInfo,
  type Listing,
  type SignedManifest,
} from '@swarmplay/core';
import { idbAll, idbDelete, idbGet, idbPut } from '../p2p/idb';

/**
 * The on-device catalog: there is no server database. Each subscribed *channel* is a signed manifest
 * (see core/manifest.ts). We fetch it, verify it against the PINNED public key, keep the verified copy in
 * IndexedDB, and search it locally. Offline, the last verified copy is used.
 */
export interface ChannelRecord {
  publicKey: string;
  name: string;
  manifestUrl: string;
  /** The built-in channel served with the app. It can be refreshed but not removed. */
  builtin: boolean;
  /** Heard from someone on the same network (the nearby lobby), not subscribed to by address. */
  lobby?: boolean;
  /** ...and specifically from the opt-in public swarm (strangers anywhere), which gets stricter limits and an "unverified" label. */
  public?: boolean;
  seq: number;
  signed: SignedManifest | null;
  lastFetchedAt: number | null;
  lastError: string | null;
}

interface CatalogState {
  ready: boolean;
  refreshing: boolean;
  channels: ChannelRecord[];
  tracks: CatalogTrack[];
  /** Songs shared by people on the same network. A separate list: nobody vouched for these in advance. */
  nearbyTracks: CatalogTrack[];
  /** Songs from the public swarm: strangers anywhere. Kept apart from nearby songs and labelled unverified. */
  publicTracks: CatalogTrack[];
  /** infohash -> channel info (used for the "report" link). */
  channelOf: Record<string, ChannelInfo>;
  /** infohash -> how many different people list that song (the same song from several sharers is one row). */
  sharers: Record<string, number>;
  blocked: ReadonlySet<string>;
  load(): Promise<void>;
  refresh(): Promise<void>;
  addChannel(manifestUrl: string, publicKey: string): Promise<{ ok: boolean; message?: string }>;
  /** A catalog arrived from a nearby device. `changed` tells the caller whether it is news worth passing on. */
  ingestNearby(raw: unknown, ownKey?: string): Promise<{ ok: boolean; changed: boolean }>;
  /** A catalog arrived from the public swarm (stricter limits than nearby). */
  ingestPublic(raw: unknown, ownKey?: string): Promise<{ ok: boolean; changed: boolean }>;
  forgetNearby(publicKey: string, ignore?: boolean): Promise<void>;
  removeChannel(publicKey: string): Promise<void>;
}

const KEY_RE = /^[A-Za-z0-9_-]{43}$/; // raw Ed25519 public key, base64url

async function fetchSigned(url: string): Promise<unknown> {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  if (text.length > 20 * 1024 * 1024) throw new Error('manifest is too large');
  return JSON.parse(text);
}

/** Verify, enforce anti-rollback, and return the updated record (or the old one + an error message). */
async function update(rec: ChannelRecord): Promise<ChannelRecord> {
  try {
    const raw = await fetchSigned(rec.manifestUrl);
    const v = await verifyManifest(raw, rec.publicKey);
    if (!v.ok) return { ...rec, lastError: v.error.message };
    if (v.value.manifest.seq < rec.seq)
      return { ...rec, lastError: 'Ignored an older version of the catalog (possible rollback).' };
    return {
      ...rec,
      name: v.value.manifest.channel.name,
      seq: v.value.manifest.seq,
      signed: raw as SignedManifest,
      lastFetchedAt: Date.now(),
      lastError: null,
    };
  } catch (e) {
    return {
      ...rec,
      lastError:
        e instanceof Error
          ? `Could not reach the channel (${e.message}). Using the saved copy.`
          : 'Could not reach the channel.',
    };
  }
}

/** Rebuild the merged track lists from each channel's saved manifest. Re-verifies: IndexedDB isn't trusted blindly. */
async function derive(channels: ChannelRecord[]) {
  const tracks: CatalogTrack[] = [];
  const nearbyTracks: CatalogTrack[] = [];
  const publicTracks: CatalogTrack[] = [];
  const channelOf: Record<string, ChannelInfo> = {};
  const blocked = new Set<string>();
  const verified: Array<{ rec: ChannelRecord; v: Awaited<ReturnType<typeof verifyManifest>> }> = [];
  for (const rec of channels)
    if (rec.signed) verified.push({ rec, v: await verifyManifest(rec.signed, rec.publicKey) });
  // Only channels the user subscribed to can block. A channel can only ever REMOVE content, so their union
  // applies to everything, nearby songs included. Nearby publishers are strangers and get no such power.
  for (const { rec, v } of verified)
    if (v.ok && !rec.lobby) v.value.blocked.forEach((h) => blocked.add(h));
  // Order matters for duplicates: subscribed channels win, then nearby (someone on your network), then the public swarm.
  const rank = (r: ChannelRecord) => (r.public ? 2 : r.lobby ? 1 : 0);
  const listings: Array<Listing<CatalogTrack>> = [];
  const firstSeen = new Map<string, { level: number; channel: ChannelInfo }>();
  for (const level of [0, 1, 2]) {
    for (const { rec, v } of verified) {
      if (!v.ok || rank(rec) !== level) continue;
      for (const t of v.value.tracks) {
        if (blocked.has(t.sha256)) continue;
        listings.push({ track: t, sharer: rec.publicKey });
        if (!firstSeen.has(t.infohash))
          firstSeen.set(t.infohash, { level, channel: v.value.manifest.channel });
      }
    }
  }
  // The same song from several sharers is one row (the first listing's) plus a count of how many people share it.
  const { tracks: unique, sharers } = collapseListings(listings, blocked);
  for (const t of unique) {
    const first = firstSeen.get(t.infohash);
    if (!first) continue;
    (first.level === 2 ? publicTracks : first.level === 1 ? nearbyTracks : tracks).push(t);
    channelOf[t.infohash] = first.channel;
  }
  return {
    tracks,
    nearbyTracks,
    publicTracks,
    channelOf,
    sharers,
    blocked: blocked as ReadonlySet<string>,
  };
}

async function builtin(): Promise<ChannelRecord | null> {
  try {
    const res = await fetch('/catalog/channel.json', { cache: 'no-store' });
    if (!res.ok) return null;
    const c = (await res.json()) as { name?: string; publicKey?: string; manifestUrl?: string };
    if (
      typeof c.publicKey !== 'string' ||
      !KEY_RE.test(c.publicKey) ||
      typeof c.manifestUrl !== 'string'
    )
      return null;
    return {
      publicKey: c.publicKey,
      name: String(c.name ?? 'Channel').slice(0, 80),
      manifestUrl: new URL(c.manifestUrl, location.origin).toString(),
      builtin: true,
      seq: 0,
      signed: null,
      lastFetchedAt: null,
      lastError: null,
    };
  } catch {
    return null; // offline on the very first visit: nothing to show yet
  }
}

export const useCatalog = create<CatalogState>((set, get) => {
  const commit = async (channels: ChannelRecord[]) => {
    const d = await derive(channels);
    set({ channels, ...d });
  };
  const persist = (rec: ChannelRecord) =>
    idbPut('channels', rec.publicKey, rec).catch(() => undefined);

  /** Shared by the nearby lobby and the public swarm; `isPublic` selects the stricter limits and the origin label. */
  const ingestLobby = async (
    raw: unknown,
    ownKey: string | undefined,
    isPublic: boolean,
  ): Promise<{ ok: boolean; changed: boolean }> => {
    const MAX_CHANNELS = isPublic ? PUBLIC_LIMITS.maxChannels : 50;
    const MAX_TRACKS = isPublic ? PUBLIC_LIMITS.maxTracksPerChannel : 300;
    const key = (raw as { manifest?: { channel?: { publicKey?: unknown } } } | null)?.manifest
      ?.channel?.publicKey;
    if (typeof key !== 'string' || !KEY_RE.test(key) || key === ownKey)
      return { ok: false, changed: false };
    const ignored = ((await idbGet<string[]>('settings', 'nearbyIgnored').catch(() => undefined)) ??
      []) as string[];
    if (ignored.includes(key)) return { ok: false, changed: false };
    const existing = get().channels.find((c) => c.publicKey === key);
    if (existing && !existing.lobby) return { ok: false, changed: false }; // a subscribed channel keeps its own, pinned, source
    // Someone on your own network outranks the same key arriving from strangers.
    if (existing && isPublic && !existing.public) return { ok: false, changed: false };
    if (
      !existing &&
      get().channels.filter((c) => c.lobby && Boolean(c.public) === isPublic).length >= MAX_CHANNELS
    )
      return { ok: false, changed: false };
    // Trust on first use: the key is whatever the sender claims, so this only proves the catalog is intact and
    // really from that key, never that the publisher is honest. Licenses and sources are still required per song.
    const v = await verifyManifest(raw, key);
    if (!v.ok || v.value.tracks.length > MAX_TRACKS) return { ok: false, changed: false };
    if (existing && v.value.manifest.seq <= existing.seq) return { ok: true, changed: false };
    const rec: ChannelRecord = {
      publicKey: key,
      name: v.value.manifest.channel.name,
      manifestUrl: '',
      builtin: false,
      lobby: true,
      public: isPublic || undefined,
      seq: v.value.manifest.seq,
      signed: raw as SignedManifest,
      lastFetchedAt: Date.now(),
      lastError: null,
    };
    await persist(rec);
    await commit([...get().channels.filter((c) => c.publicKey !== key), rec]);
    return { ok: true, changed: true };
  };

  return {
    ready: false,
    refreshing: false,
    channels: [],
    tracks: [],
    nearbyTracks: [],
    publicTracks: [],
    channelOf: {},
    sharers: {},
    blocked: new Set(),

    async load() {
      if (get().ready) return;
      let channels = (await idbAll<ChannelRecord>('channels').catch(() => [])) as ChannelRecord[];
      await commit(channels); // show the saved copy immediately (works offline)
      set({ ready: true });
      const b = await builtin();
      if (b && !channels.some((c) => c.publicKey === b.publicKey)) {
        channels = [b, ...channels];
        await persist(b);
        await commit(channels);
      }
      void get().refresh();
    },

    async refresh() {
      if (get().refreshing) return;
      set({ refreshing: true });
      try {
        const next: ChannelRecord[] = [];
        for (const rec of get().channels) {
          if (rec.lobby) {
            next.push(rec); // nearby catalogs are only ever refreshed by the people who share them
            continue;
          }
          const upd = await update(rec);
          next.push(upd);
          await persist(upd);
        }
        await commit(next);
      } finally {
        set({ refreshing: false });
      }
    },

    async addChannel(manifestUrl, publicKey) {
      const key = publicKey.trim();
      if (!KEY_RE.test(key))
        return {
          ok: false,
          message: 'That is not a valid channel key (43 characters, letters, digits, - and _).',
        };
      let url: URL;
      try {
        url = new URL(manifestUrl.trim());
      } catch {
        return { ok: false, message: 'Enter the full https:// address of the channel file.' };
      }
      if (url.protocol !== 'https:' && url.hostname !== 'localhost')
        return { ok: false, message: 'Channels must be served over https.' };
      if (get().channels.some((c) => c.publicKey === key))
        return { ok: false, message: 'You already subscribe to this channel.' };
      const rec = await update({
        publicKey: key,
        name: 'New channel',
        manifestUrl: url.toString(),
        builtin: false,
        seq: 0,
        signed: null,
        lastFetchedAt: null,
        lastError: null,
      });
      if (!rec.signed)
        return { ok: false, message: rec.lastError ?? 'Could not load that channel.' };
      await persist(rec);
      await commit([...get().channels, rec]);
      return { ok: true };
    },

    ingestNearby: (raw, ownKey) => ingestLobby(raw, ownKey, false),
    ingestPublic: (raw, ownKey) => ingestLobby(raw, ownKey, true),

    async forgetNearby(publicKey, ignore = false) {
      await idbDelete('channels', publicKey).catch(() => undefined);
      if (ignore) {
        const cur = ((await idbGet<string[]>('settings', 'nearbyIgnored').catch(() => undefined)) ??
          []) as string[];
        await idbPut('settings', 'nearbyIgnored', [...new Set([...cur, publicKey])]).catch(
          () => undefined,
        );
      }
      await commit(get().channels.filter((c) => c.publicKey !== publicKey));
    },

    async removeChannel(publicKey) {
      const rec = get().channels.find((c) => c.publicKey === publicKey);
      if (!rec || rec.builtin) return;
      await idbDelete('channels', publicKey).catch(() => undefined);
      await commit(get().channels.filter((c) => c.publicKey !== publicKey));
    },
  };
});
