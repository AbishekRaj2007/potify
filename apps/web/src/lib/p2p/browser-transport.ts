'use client';
import {
  addBytesByPath,
  emptyBytesBySource,
  playbackSafeBps,
  type BytesByPath,
  type PeerPath,
  sourceKey,
  type BytesByHost,
  type BytesBySource,
  type CatalogTrack,
  type Transport,
  type TrackSession,
  webSeedUrls,
} from '@swarmplay/core';
import { publicEnv } from '../env';
import { idbGet, idbPut } from './idb';
import { MemoryChunkStore } from './memory-store';
import { watchPeerLocality } from './peer-locality';
import { getWebTorrentClient } from './swarm-client';
import type { WtTorrent, WtWire } from './wt-types';

/** A magnet link: the swarm itself supplies the torrent metadata (used for songs shared nearby, which have no hosted .torrent file). */
export const magnetFor = (infohash: string): string =>
  `magnet:?xt=urn:btih:${infohash}${publicEnv.trackers.map((t) => `&tr=${encodeURIComponent(t)}`).join('')}`;

/** .torrent bytes, cached in IndexedDB so seeding after a reload (and offline) needs no network. */
export async function loadTorrentBytes(
  track: CatalogTrack,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const cached = await idbGet<Uint8Array>('torrents', track.infohash);
  if (cached) return cached;
  if (!track.torrentUrl) throw new Error('No torrent file for this track.');
  const res = await fetch(track.torrentUrl, { signal });
  if (!res.ok) throw new Error(`Torrent file unavailable (${res.status}).`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > 1_000_000) throw new Error('Torrent file too large.');
  await idbPut('torrents', track.infohash, bytes).catch(() => undefined);
  return bytes;
}

/**
 * Which web seed URL a wire belongs to. WebTorrent keeps that only in the torrent's internal peer list (`_peers`,
 * keyed by the URL for web seeds), not on the wire, so we look it up there. Best effort: if a WebTorrent upgrade
 * renames that private field, bytes are credited to "unknown" instead of failing.
 */
function webSeedHost(t: WtTorrent, wire: WtWire): string {
  const peers = (t as unknown as { _peers?: unknown })._peers;
  if (peers instanceof Map)
    for (const p of peers.values() as Iterable<{ type?: string; id?: string; wire?: unknown }>)
      if (p.type === 'webSeed' && p.wire === wire && typeof p.id === 'string')
        return sourceKey(p.id) ?? p.id;
  return 'unknown';
}

/**
 * Splits a torrent's received bytes into peers vs web seed (and web seed by host: primary vs each mirror),
 * surviving wires that close mid-download.
 */
function trackSources(t: WtTorrent): {
  bytes: () => BytesBySource;
  webBytes: () => BytesByHost;
  peerPathBytes: () => BytesByPath;
  notePath: (w: WtWire, path: PeerPath) => void;
} {
  const closed = { peers: 0, webseed: 0 };
  // Peer connections by path, as the locality check measures them (peer-locality.ts); unmeasured ones are left out.
  const paths = new WeakMap<WtWire, PeerPath>();
  const closedPaths: BytesByPath = {};
  const pathBytes = (w: WtWire): BytesByPath => {
    const p = paths.get(w);
    return p ? { [p]: w.downloaded } : {};
  };
  const closedHosts: BytesByHost = {};
  // Resolve each web seed's host when it attaches: by the time it closes, WebTorrent may have dropped the peer.
  const hosts = new WeakMap<WtWire, string>();
  const hostOf = (w: WtWire) => hosts.get(w) ?? 'unknown';
  const attach = (w: WtWire) => {
    if (w.type === 'webSeed') hosts.set(w, webSeedHost(t, w));
    w.on('close', () => {
      if (w.type === 'webSeed') {
        closed.webseed += w.downloaded;
        closedHosts[hostOf(w)] = (closedHosts[hostOf(w)] ?? 0) + w.downloaded;
      } else {
        closed.peers += w.downloaded;
        addBytesByPath(closedPaths, pathBytes(w));
      }
    });
  };
  t.wires.forEach(attach);
  t.on('wire', ((w: WtWire) => attach(w)) as never);
  return {
    bytes: () => {
      let peers = closed.peers;
      let webseed = closed.webseed;
      for (const w of t.wires) {
        if (w.type === 'webSeed') webseed += w.downloaded;
        else peers += w.downloaded;
      }
      return { ...emptyBytesBySource(), peers, webseed };
    },
    peerPathBytes: () => {
      const out: BytesByPath = { ...closedPaths };
      for (const w of t.wires) if (w.type !== 'webSeed') addBytesByPath(out, pathBytes(w));
      return out;
    },
    notePath: (w, path) => paths.set(w, path),
    webBytes: () => {
      const out: BytesByHost = { ...closedHosts };
      for (const w of t.wires)
        if (w.type === 'webSeed') out[hostOf(w)] = (out[hostOf(w)] ?? 0) + w.downloaded;
      return out;
    },
  };
}

const waitFor = (t: WtTorrent, ev: 'ready' | 'done', signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if ((ev === 'ready' && t.ready) || (ev === 'done' && t.done)) return resolve();
    const onErr = (e: unknown) => reject(e instanceof Error ? e : new Error('Torrent error'));
    t.once('error', onErr as never);
    t.once(ev, (() => resolve()) as never);
    signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  });

/**
 * Core `Transport` over the browser WebTorrent client: peers + web seed mixed by the library.
 * In-flight data lives in memory (see memory-store.ts); CacheManager persists it after verification.
 */
export function createBrowserSwarmTransport(): Transport {
  const inflight = new Map<string, WtTorrent>();

  async function acquire(
    track: CatalogTrack,
    signal: AbortSignal,
    headOnly = false,
  ): Promise<WtTorrent> {
    const client = await getWebTorrentClient();
    const existing = inflight.get(track.infohash) ?? (await client.get(track.infohash));
    if (existing && !existing.destroyed) return existing;
    // Hosted .torrent (or one we saved earlier) if there is one; otherwise ask the swarm by its infohash.
    const saved = await idbGet<Uint8Array>('torrents', track.infohash);
    const source: Uint8Array | string =
      saved ??
      (track.torrentUrl ? await loadTorrentBytes(track, signal) : magnetFor(track.infohash));
    // `deselect` starts with NO pieces wanted: a prefetch then asks only for the head of the file
    // instead of WebTorrent's default of downloading the whole torrent in the background.
    // Every web source from the SIGNED catalog (primary + mirrors) joins the swarm as a web seed, so a mirror
    // added after the .torrent was built still helps; WebTorrent merges this with the file's own url-list.
    const urlList = webSeedUrls(track);
    const t = client.add(source, {
      store: MemoryChunkStore,
      announce: publicEnv.trackers,
      deselect: headOnly,
      ...(urlList.length ? { urlList } : {}),
    });
    inflight.set(track.infohash, t);
    if (typeof source === 'string') {
      // Keep the metadata we just learned so this device can seed the song after a reload.
      t.once('ready', (() => {
        if (t.torrentFile)
          void idbPut('torrents', track.infohash, t.torrentFile).catch(() => undefined);
      }) as never);
    }
    return t;
  }

  return {
    async open(track, { signal }): Promise<TrackSession> {
      const t = await acquire(track, signal);
      const sources = trackSources(t);
      // Prefer close, direct peers while this song downloads (core peer-locality.ts).
      const locality = watchPeerLocality(
        t,
        signal,
        playbackSafeBps(track.sizeBytes, track.durationS),
        sources.notePath,
      );
      const ready = waitFor(t, 'ready', signal).then(() => {
        // Make sure the whole file is wanted (a prefetched torrent only wanted its head), and that
        // playback gets the head of the file first: the first pieces are requested ahead of everything else.
        t.select(0, t.pieces.length - 1, 0);
        t.critical(0, Math.min(t.pieces.length - 1, 3));
      });
      ready.catch(() => undefined);
      const completed = waitFor(t, 'done', signal).then(async () => {
        // Record every peer's path before the bytes are counted (Stats "Peer connections").
        await locality.measureNow();
        const file = t.files[0];
        if (!file) throw new Error('Empty torrent');
        return new Uint8Array(await file.arrayBuffer());
      });
      completed.catch(() => undefined);
      await ready.catch(() => undefined); // surfaced again through session.ready below
      const src = t.ready && t.files[0] ? t.files[0].streamURL : '';
      return {
        src,
        ready: t.ready ? Promise.resolve() : ready,
        completed,
        bytes: sources.bytes,
        webBytes: sources.webBytes,
        peerPathBytes: sources.peerPathBytes,
        destroy() {
          inflight.delete(track.infohash);
          void getWebTorrentClient().then((c) => c.remove(track.infohash).catch(() => undefined));
        },
      };
    },

    /** Warm up the head of the next queued track so it starts instantly. */
    async prefetch(track, { signal }) {
      const t = await acquire(track, signal, true);
      await waitFor(t, 'ready', signal);
      t.select(0, Math.min(t.pieces.length - 1, 7), 1);
    },
  };
}
