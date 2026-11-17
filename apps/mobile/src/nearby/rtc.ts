import { RTCPeerConnection } from 'react-native-webrtc';
import { joinRoom, type Room } from 'trystero/nostr';
import {
  RTC_APP_ID,
  RTC_MAX_FILE_BYTES,
  RtcWire,
  songRoomId,
  type JoinedRoom,
  type LobbyNode,
} from '@swarmplay/core';

/**
 * The phone's side of the web's torrent-free path (apps/web/src/lib/p2p/rtc.ts), speaking the same protocol: devices
 * meet through Nostr relays (wss on 443) and talk over WebRTC data channels. Same app id, relays, room names and
 * actions, so a phone and a browser on the same network see each other.
 *  - the lobby room carries signed catalogs (core's LobbyNode over RtcWire);
 *  - one room per song: a peer that has the song answers a "file" request with the whole file.
 */
const RELAYS = [
  'wss://relay.damus.io',
  'wss://nos.lol',
  'wss://relay.primal.net',
  'wss://relay.snort.social',
];

const config = {
  appId: RTC_APP_ID,
  maxReceiveBytes: RTC_MAX_FILE_BYTES + 1024 * 1024,
  relayConfig: { urls: RELAYS, redundancy: RELAYS.length },
  // React Native has no global RTCPeerConnection; trystero takes one explicitly.
  rtcPolyfill: RTCPeerConnection as unknown as typeof globalThis.RTCPeerConnection,
};
const FILE = 'file';
/** How long to wait for someone holding the song to show up (relays plus the WebRTC handshake take a few seconds). */
const DISCOVERY_MS = 10_000;
const REQUEST_TIMEOUT_MS = 60_000;

const toBytes = (v: unknown): Uint8Array | null => {
  if (v instanceof Uint8Array) return v;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  return null;
};

/** Join a room and run the catalog-gossip node over it (the web's joinLobbyRtc). */
export function joinLobbyRtc(roomName: string, node: LobbyNode): JoinedRoom {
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
  action.onMessage = (raw, { peerId }) => {
    const bytes = toBytes(raw);
    if (bytes) wires.get(peerId)?.receive(bytes);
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

/** Hands out peers as they join a song's room, so the next one can be tried if the first can't help. */
function peerQueue(room: Room) {
  const waiting: Array<(id: string | null) => void> = [];
  const ready: string[] = [];
  room.onPeerJoin = (id) => {
    const w = waiting.shift();
    if (w) w(id);
    else ready.push(id);
  };
  return (timeoutMs: number, signal: AbortSignal) =>
    new Promise<string | null>((resolve) => {
      const first = ready.shift();
      if (first) return resolve(first);
      const done = (id: string | null) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        const i = waiting.indexOf(done);
        if (i >= 0) waiting.splice(i, 1);
        resolve(id);
      };
      const onAbort = () => done(null);
      const timer = setTimeout(() => done(null), timeoutMs);
      signal.addEventListener('abort', onAbort);
      waiting.push(done);
    });
}

/**
 * Ask whoever holds `infohash` for the whole file. Peers are strangers: the caller checks the bytes against the
 * catalog's SHA-256 before keeping or playing them.
 */
export async function requestSong(
  infohash: string,
  signal: AbortSignal,
): Promise<Uint8Array | null> {
  const room = joinRoom(config, songRoomId(infohash));
  try {
    const action = room.makeAction<string, ArrayBuffer>(FILE, { kind: 'request' });
    const nextPeer = peerQueue(room);
    for (let wait = DISCOVERY_MS; !signal.aborted; wait = 2000) {
      const peer = await nextPeer(wait, signal);
      if (!peer) return null; // nobody (else) turned up in time
      try {
        const raw = await action.request(infohash, {
          target: peer,
          timeoutMs: REQUEST_TIMEOUT_MS,
          signal,
        });
        const bytes = toBytes(raw);
        if (bytes && bytes.length > 0 && bytes.length <= RTC_MAX_FILE_BYTES) return bytes;
      } catch {
        // that peer can't serve it (it may only be downloading too): try the next one
      }
    }
    return null;
  } finally {
    void room.leave().catch(() => undefined);
  }
}

/** Offers songs saved on this phone to nearby peers: one room per song, left when it is removed or the lobby stops. */
export class RtcSeeder {
  private rooms = new Map<string, Room>();
  uploaded = 0;

  has(infohash: string): boolean {
    return this.rooms.has(infohash);
  }
  held(): string[] {
    return [...this.rooms.keys()];
  }

  serve(infohash: string, read: () => Promise<Uint8Array | null>): void {
    if (this.rooms.has(infohash)) return;
    const room = joinRoom(config, songRoomId(infohash));
    room.makeAction<string, ArrayBuffer>(FILE, {
      kind: 'request',
      onRequest: async (wanted) => {
        // Only ever serve the song this room is for (the peer is untrusted).
        if (wanted !== infohash) throw new Error('wrong song');
        const bytes = await read();
        if (!bytes || bytes.length > RTC_MAX_FILE_BYTES) throw new Error('not available');
        this.uploaded += bytes.length;
        return bytes.slice().buffer;
      },
    });
    this.rooms.set(infohash, room);
  }

  stop(infohash: string): void {
    const room = this.rooms.get(infohash);
    this.rooms.delete(infohash);
    void room?.leave().catch(() => undefined);
  }

  stopAll(): void {
    for (const h of [...this.rooms.keys()]) this.stop(h);
  }
}
