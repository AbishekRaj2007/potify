import {
  collapseListings,
  verifyManifest,
  type CatalogTrack,
  type SignedManifest,
} from '@swarmplay/core';

/**
 * Catalogs heard in the Nearby lobby, with the web's rules (apps/web/src/lib/catalog/store.ts ingestLobby/derive):
 *  - trust on first use: the key is whatever the sender claims, so a signature only proves the catalog is intact and
 *    really from that key, never that the publisher is honest. Licenses and sources are still required per song;
 *  - limits so a stranger cannot make us store or show unbounded data (50 people, 300 songs each);
 *  - a newer catalog from the same key replaces the old one; an older one is ignored;
 *  - blocked people are ignored for good; the channel's blocklist removes songs everywhere, Nearby included.
 * Pure functions: the lobby (lobby.ts) feeds them and stores the result.
 */
export const MAX_NEARBY_PUBLISHERS = 50;
export const MAX_NEARBY_TRACKS = 300;
const KEY_RE = /^[A-Za-z0-9_-]{43}$/;

export interface NearbyChannel {
  publicKey: string;
  name: string;
  seq: number;
  signed: SignedManifest;
  tracks: CatalogTrack[];
}

export type IngestResult =
  { changed: true; channels: NearbyChannel[] } | { changed: false; channels: NearbyChannel[] };

export async function ingestNearby(
  channels: readonly NearbyChannel[],
  raw: unknown,
  opts: { ignored: ReadonlySet<string>; ownChannelKey: string },
): Promise<IngestResult> {
  const same = { changed: false as const, channels: [...channels] };
  const key = (raw as { manifest?: { channel?: { publicKey?: unknown } } } | null)?.manifest
    ?.channel?.publicKey;
  if (typeof key !== 'string' || !KEY_RE.test(key)) return same;
  // Your own channel keeps its pinned source; someone replaying it in the lobby changes nothing.
  if (key === opts.ownChannelKey || opts.ignored.has(key)) return same;
  const existing = channels.find((c) => c.publicKey === key);
  if (!existing && channels.length >= MAX_NEARBY_PUBLISHERS) return same;
  const v = await verifyManifest(raw, key);
  if (!v.ok || v.value.tracks.length > MAX_NEARBY_TRACKS) return same;
  if (existing && v.value.manifest.seq <= existing.seq) return same;
  const rec: NearbyChannel = {
    publicKey: key,
    name: v.value.manifest.channel.name,
    seq: v.value.manifest.seq,
    signed: raw as SignedManifest,
    tracks: v.value.tracks,
  };
  return { changed: true, channels: [...channels.filter((c) => c.publicKey !== key), rec] };
}

export interface NearbyView {
  tracks: CatalogTrack[];
  ids: Record<string, true>;
  sharers: Record<string, number>;
  publishers: Array<{ publicKey: string; name: string }>;
}

/** What the screens show: one row per song (several sharers counted), blocked and channel songs left out. */
export function deriveNearby(
  channels: readonly NearbyChannel[],
  blocked: ReadonlySet<string>,
  inChannel: ReadonlySet<string>,
): NearbyView {
  const { tracks, sharers } = collapseListings(
    channels.flatMap((c) => c.tracks.map((track) => ({ track, sharer: c.publicKey }))),
    blocked,
  );
  const shown = tracks.filter((t) => !inChannel.has(t.infohash));
  return {
    tracks: shown,
    ids: Object.fromEntries(tracks.map((t) => [t.infohash, true as const])),
    sharers,
    publishers: channels.map((c) => ({ publicKey: c.publicKey, name: c.name })),
  };
}
