import type { LobbyWire } from './lobby';

/**
 * The "torrent-free" peer path. Some networks (offices, schools; Fortinet and similar firewalls) block BitTorrent
 * trackers and their signalling, so peers never find each other. Here peers meet through Nostr relays instead
 * (plain `wss://` on port 443, which looks like ordinary web traffic) and then talk over a direct WebRTC data
 * channel. This file is the browser-free part: naming and a small adapter, so it can be unit-tested in Node.
 */
export const RTC_APP_ID = 'swarmplay-v1';
/** A song bigger than this is refused (peers are untrusted; the SHA-256 check still runs on whatever arrives). */
export const RTC_MAX_FILE_BYTES = 60 * 1024 * 1024;

/** One room per song: only devices holding or wanting that song join it, so a room stays small. */
export const songRoomId = (infohash: string): string => `song:${infohash.toLowerCase()}`;
/** One room per network (the lobby's hashed room id), used to trade signed catalogs. */
export const lobbyRoomId = (roomId: string): string => `lobby:${roomId}`;

/**
 * Makes one Trystero peer look like a WebTorrent wire, so the existing LobbyNode (catalog gossip) runs
 * unchanged on top of it. `send` delivers bytes to that peer; `receive` is called with bytes from it.
 */
export class RtcWire implements LobbyWire {
  private extension: { onExtendedHandshake?(): void; onMessage(buf: Uint8Array): void } | null =
    null;
  private closeHandlers: Array<() => void> = [];
  constructor(private readonly send: (data: Uint8Array) => void) {}

  use(extension: unknown): void {
    const Ext = extension as new () => NonNullable<RtcWire['extension']>;
    this.extension = new Ext();
    this.extension.onExtendedHandshake?.(); // the data channel is already open: nothing to negotiate
  }
  extended(_name: string, data: Uint8Array): void {
    this.send(data);
  }
  on(event: 'close', cb: () => void): void {
    if (event === 'close') this.closeHandlers.push(cb);
  }
  receive(data: Uint8Array): void {
    this.extension?.onMessage(data);
  }
  close(): void {
    const handlers = this.closeHandlers;
    this.closeHandlers = [];
    handlers.forEach((h) => h());
  }
}
