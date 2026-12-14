'use client';
import {
  RTC_APP_ID,
  RTC_MAX_FILE_BYTES,
  RtcWire,
  SwarmplayError,
  compareLinks,
  emptyBytesBySource,
  formatMime,
  songRoomId,
  type BytesByPath,
  type BytesBySource,
  type CatalogTrack,
  type JoinedRoom,
  type LobbyNode,
  type PeerLink,
  type PeerPath,
  type TrackSession,
  type Transport,
} from '@swarmplay/core';
import type { Room } from 'trystero/nostr';
import { publicEnv } from '../env';
import { readLink } from './peer-locality';

/**
 * Peers without BitTorrent: devices meet through Nostr relays (wss:// on 443, which firewalls that block
 * torrent trackers usually leave alone) and then move the file over a direct WebRTC data channel.
 * Trade-off vs WebTorrent: the whole file moves from ONE peer and plays when it has fully arrived (no
 * streaming, no multi-peer swarming). Fine for songs (a few MB), and the SHA-256 check still gates the cache.
 * Loaded lazily so the library is only downloaded when this path is used.
 */
const load = () => import('trystero/nostr');
/**
 * Relays used to introduce peers. The library's built-in list contains relays that are dead or whose certificates
 * fail (seen in practice), and every failed one is noise and lost chances to connect, so we name a few large, long-lived
 * public relays ourselves. Override with NEXT_PUBLIC_NOSTR_RELAYS (e.g. your own relay).
 */
const DEFAULT_RELAYS = [
  'wss://relay.damus.io',
  'wss://nos.lol',
  'wss://relay.primal.net',
  'wss://relay.snort.social',
];
const relayUrls = publicEnv.nostrRelays.length > 0 ? publicEnv.nostrRelays : DEFAULT_RELAYS;
const config = {
  appId: RTC_APP_ID,
  maxReceiveBytes: RTC_MAX_FILE_BYTES + 1024 * 1024,
  relayConfig: { urls: relayUrls, redundancy: relayUrls.length },
};
const FILE = 'file'; // action name for "send me the song of this room"
/** How long to wait for a peer to show up in the song's room before giving up (relays plus the WebRTC handshake take a few seconds). */
const DISCOVERY_MS = 8000;
const REQUEST_TIMEOUT_MS = 45_000;

export const rtcSupported = (): boolean =>
  typeof window !== 'undefined' && typeof RTCPeerConnection !== 'undefined';

const toBytes = async (v: unknown): Promise<Uint8Array> => {
  if (v instanceof Uint8Array) return v;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  if (v instanceof Blob) return new Uint8Array(await v.arrayBuffer());
  throw new SwarmplayError('rtc', 'A peer sent something that is not a file.');
};

/** After the first peer turns up, wait this long for others, so a closer one can be asked first. */
const GATHER_MS = 400;

interface RankedPeer {
  id: string;
  path: PeerPath;
}

/**
 * `ids` best-connected first (core `compareLinks`: same network, direct, then lowest round-trip time; relayed last),
 * read from each peer's RTCPeerConnection stats. Peers that cannot be measured keep their place after the rest.
 */
export async function bestFirst(
  room: Pick<Room, 'getPeers'>,
  ids: string[],
): Promise<RankedPeer[]> {
  const pcs = room.getPeers();
  const links: PeerLink[] = await Promise.all(
    ids.map(async (id) => {
      const pc = pcs[id];
      const l = pc
        ? await readLink(pc).catch(() => ({ path: 'unknown' as const, rttMs: null }))
        : { path: 'unknown' as const, rttMs: null };
      return { id, ...l, downloadBps: 0, downloadedBytes: 0 };
    }),
  );
  return links.sort(compareLinks).map(({ id, path }) => ({ id, path }));
}

/** Hands out peers as they join the room, best-connected first, so we can try the next one if one can't help. */
function peerQueue(room: Room) {
  const waiting: Array<(id: string) => void> = [];
  const ready: string[] = [];
  let gathered = false;
  room.onPeerJoin = (id) => {
    const w = waiting.shift();
    if (w) w(id);
    else ready.push(id);
  };
  const sleep = (ms: number, signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      const t = setTimeout(resolve, ms);
      signal.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
    });
  const arrival = (timeoutMs: number, signal: AbortSignal) =>
    new Promise<string | null>((resolve) => {
      const first = ready.shift();
      if (first) return resolve(first);
      const done = (id: string | null) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        resolve(id);
      };
      const onAbort = () => done(null);
      const timer = setTimeout(() => {
        const i = waiting.indexOf(done as (id: string) => void);
        if (i >= 0) waiting.splice(i, 1);
        done(null);
      }, timeoutMs);
      signal.addEventListener('abort', onAbort, { once: true });
      waiting.push(done as (id: string) => void);
    });
  return async (timeoutMs: number, signal: AbortSignal): Promise<RankedPeer | null> => {
    const first = await arrival(timeoutMs, signal);
    if (!first) return null;
    ready.unshift(first);
    if (!gathered) {
      gathered = true;
      await sleep(GATHER_MS, signal);
    }
    const ranked = await bestFirst(room, ready.splice(0));
    const best = ranked.shift() ?? null;
    ready.push(...ranked.map((p) => p.id));
    return best;
  };
}

/** Core `Transport`: find a peer holding the song and download the whole file from it. */
export function createRtcTransport(): Transport {
  return {
    async open(track: CatalogTrack, { signal }): Promise<TrackSession> {
      if (!rtcSupported()) throw new SwarmplayError('rtc', 'WebRTC is not available here.');
      const { joinRoom } = await load();
      const room = joinRoom(config, songRoomId(track.infohash));
      let url = '';
      const destroy = () => {
        // The <audio> element plays straight from this blob URL and the fetcher destroys the session as soon as the
        // file is verified and cached, so revoking now would cut playback. Revoke later (the cache copy outlives it).
        if (url) setTimeout(() => URL.revokeObjectURL(url), 15 * 60_000);
        void room.leave().catch(() => undefined);
      };
      try {
        const action = room.makeAction<string, ArrayBuffer>(FILE, { kind: 'request' });
        const nextPeer = peerQueue(room);
        let data: Uint8Array | null = null;
        let from: PeerPath = 'unknown';
        for (let wait = DISCOVERY_MS; !data; wait = 1500) {
          const peer = await nextPeer(wait, signal);
          if (!peer) break; // nobody (else) turned up in time
          try {
            const raw = await action.request(track.infohash, {
              target: peer.id,
              timeoutMs: REQUEST_TIMEOUT_MS,
              signal,
            });
            const bytes = await toBytes(raw);
            if (bytes.length > 0 && bytes.length <= RTC_MAX_FILE_BYTES) {
              data = bytes;
              from = peer.path;
            }
          } catch {
            // that peer can't serve it (it may only be downloading too): try the next one
          }
        }
        if (signal.aborted) throw new SwarmplayError('aborted', 'Cancelled.');
        if (!data) throw new SwarmplayError('no-peers', 'No nearby peer has this song.');
        const bytes = data;
        url = URL.createObjectURL(
          new Blob([bytes as unknown as BlobPart], {
            type: formatMime(track.format),
          }),
        );
        const mix: BytesBySource = { ...emptyBytesBySource(), peers: bytes.length };
        const paths: BytesByPath = from === 'unknown' ? {} : { [from]: bytes.length };
        return {
          src: url,
          ready: Promise.resolve(),
          completed: Promise.resolve(bytes),
          bytes: () => mix,
          peerPathBytes: () => paths,
          destroy,
        };
      } catch (e) {
        destroy();
        throw e;
      }
    },
  };
}

/**
 * Offers cached songs to peers. One room per song held; the room is left when the song is evicted or the
 * seeding rules stop. `uploaded` feeds the monthly upload cap.
 */
export class RtcSeeder {
  private rooms = new Map<string, Room>();
  uploaded = 0;

  has(infohash: string): boolean {
    return this.rooms.has(infohash);
  }
  held(): string[] {
    return [...this.rooms.keys()];
  }

  async serve(infohash: string, read: () => Promise<Blob | null>): Promise<void> {
    if (!rtcSupported() || this.rooms.has(infohash)) return;
    const { joinRoom } = await load();
    if (this.rooms.has(infohash)) return;
    const room = joinRoom(config, songRoomId(infohash));
    room.makeAction<string, ArrayBuffer>(FILE, {
      kind: 'request',
      onRequest: async (wanted) => {
        // Only ever serve the song this room is for (the peer is untrusted).
        if (wanted !== infohash) throw new Error('wrong song');
        const blob = await read();
        if (!blob || blob.size > RTC_MAX_FILE_BYTES) throw new Error('not available');
        this.uploaded += blob.size;
        return blob.arrayBuffer();
      },
    });
    this.rooms.set(infohash, room);
  }

  async stop(infohash: string): Promise<void> {
    const room = this.rooms.get(infohash);
    this.rooms.delete(infohash);
    await room?.leave().catch(() => undefined);
  }

  async stopAll(): Promise<void> {
    for (const h of [...this.rooms.keys()]) await this.stop(h);
  }
}

/** Join a room and run the catalog-gossip node over it. The handle reports how many peers are connected and leaves the room. */
export async function joinLobbyRtc(roomName: string, node: LobbyNode): Promise<JoinedRoom> {
  const { joinRoom } = await load();
  const room = joinRoom(config, roomName);
  const action = room.makeAction<ArrayBuffer>('catalog');
  const wires = new Map<string, RtcWire>();
  room.onPeerJoin = (id) => {
    const wire = new RtcWire((data) => {
      // Copy: `data` may be a view into a larger buffer.
      void action.send(data.slice().buffer, { target: id }).catch(() => undefined);
    });
    wires.set(id, wire);
    node.attach(wire);
  };
  room.onPeerLeave = (id) => {
    wires.get(id)?.close();
    wires.delete(id);
  };
  action.onMessage = async (raw, { peerId }) => {
    wires.get(peerId)?.receive(await toBytes(raw));
  };
  return {
    peerCount: () => wires.size,
    leave() {
      wires.forEach((w) => w.close());
      wires.clear();
      void room.leave().catch(() => undefined);
    },
  };
}
