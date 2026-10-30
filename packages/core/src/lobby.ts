import { sha256Hex } from './hash';

/**
 * The "nearby" lobby: devices that share a network meet in a tiny WebTorrent swarm whose name is derived
 * from that network's public address, and pass each other SIGNED catalogs over a WebTorrent wire extension.
 * Nothing here knows about the network or WebTorrent classes: it takes any `wire` with `use/extended/on`,
 * so the same code runs in the browser and in Node tests.
 */
export const LOBBY_EXT = 'swarmplay_lobby';
export const LOBBY_MAX_MESSAGE_BYTES = 300_000;
const CHUNK_BYTES = 12 * 1024; // well under the wire's message limits
const HEADER_BYTES = 8; // [messageId u32][index u16][count u16]
const MAX_PENDING = 3;

/**
 * Room id: a hash of the network's public address. Devices behind the same router share a public IPv4,
 * so they derive the same id; nobody else does (except people on the same carrier-grade NAT).
 * Hashed so the address itself is never published; note an IPv4 hash is still guessable by brute force.
 */
export async function roomIdFromAddress(address: string): Promise<string> {
  return (await sha256Hex(new TextEncoder().encode(`swarmplay-lobby-v1:${address.trim()}`))).slice(
    0,
    32,
  );
}

export const lobbyTorrentName = (roomId: string) => `swarmplay-lobby-${roomId}`;

export function frameMessage(messageId: number, payload: Uint8Array): Uint8Array[] {
  if (payload.length > LOBBY_MAX_MESSAGE_BYTES) throw new Error('lobby message too large');
  const count = Math.max(1, Math.ceil(payload.length / CHUNK_BYTES));
  const out: Uint8Array[] = [];
  for (let i = 0; i < count; i++) {
    const body = payload.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES);
    const chunk = new Uint8Array(HEADER_BYTES + body.length);
    const dv = new DataView(chunk.buffer);
    dv.setUint32(0, messageId >>> 0);
    dv.setUint16(4, i);
    dv.setUint16(6, count);
    chunk.set(body, HEADER_BYTES);
    out.push(chunk);
  }
  return out;
}

/**
 * Reassembles chunked messages from ONE peer. Peers are untrusted: sizes, counts and the number of
 * half-finished messages are all capped, and malformed chunks are ignored.
 */
export class Reassembler {
  private pending = new Map<
    number,
    { count: number; parts: Map<number, Uint8Array>; bytes: number }
  >();

  push(chunk: Uint8Array): Uint8Array | null {
    if (chunk.length < HEADER_BYTES || chunk.length > HEADER_BYTES + CHUNK_BYTES) return null;
    const dv = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    const id = dv.getUint32(0);
    const index = dv.getUint16(4);
    const count = dv.getUint16(6);
    if (
      count === 0 ||
      index >= count ||
      count > Math.ceil(LOBBY_MAX_MESSAGE_BYTES / CHUNK_BYTES) + 1
    )
      return null;
    let m = this.pending.get(id);
    if (!m) {
      if (this.pending.size >= MAX_PENDING)
        this.pending.delete(this.pending.keys().next().value as number); // drop the oldest
      m = { count, parts: new Map(), bytes: 0 };
      this.pending.set(id, m);
    }
    if (m.count !== count || m.parts.has(index)) return null;
    const body = chunk.slice(HEADER_BYTES);
    m.bytes += body.length;
    if (m.bytes > LOBBY_MAX_MESSAGE_BYTES) {
      this.pending.delete(id);
      return null;
    }
    m.parts.set(index, body);
    if (m.parts.size < m.count) return null;
    this.pending.delete(id);
    const out = new Uint8Array(m.bytes);
    let o = 0;
    for (let i = 0; i < m.count; i++) {
      const part = m.parts.get(i) as Uint8Array;
      out.set(part, o);
      o += part.length;
    }
    return out;
  }
}

/** The slice of a bittorrent-protocol `Wire` we use. */
export interface LobbyWire {
  use(extension: unknown): void;
  extended(name: string, data: Uint8Array): void;
  on(event: 'close', cb: () => void): void;
}

export interface LobbyNodeOptions {
  /** Catalogs we hold (our own + relayed ones). Sent to every peer when it connects. */
  getManifests(): unknown[];
  /** A catalog arrived from a peer. UNTRUSTED: the caller verifies its signature. */
  onManifest(raw: unknown, from: LobbyWire): void;
  onPeersChanged?(count: number): void;
}

/** Speaks the lobby protocol on every wire of the lobby torrent. */
export class LobbyNode {
  private ready = new Set<LobbyWire>();
  constructor(private readonly opts: LobbyNodeOptions) {}

  get peerCount(): number {
    return this.ready.size;
  }

  attach(wire: LobbyWire): void {
    const reassembler = new Reassembler();
    // Arrow functions close over this node, so the extension class below needs no alias for `this`.
    const onReady = () => {
      this.ready.add(wire);
      this.opts.onPeersChanged?.(this.ready.size);
      for (const m of this.opts.getManifests()) this.sendTo(wire, m);
    };
    const onData = (buf: Uint8Array) => {
      const full = reassembler.push(buf);
      if (!full) return;
      try {
        const msg = JSON.parse(new TextDecoder().decode(full)) as { t?: string; m?: unknown };
        if (msg.t === 'catalog') this.opts.onManifest(msg.m, wire);
      } catch {
        // malformed message from a peer: ignore
      }
    };
    class LobbyExtension {
      onExtendedHandshake() {
        onReady();
      }
      onMessage(buf: Uint8Array) {
        onData(buf);
      }
    }
    (LobbyExtension.prototype as unknown as { name: string }).name = LOBBY_EXT;
    wire.use(LobbyExtension);
    wire.on('close', () => {
      if (this.ready.delete(wire)) this.opts.onPeersChanged?.(this.ready.size);
    });
  }

  private sendTo(wire: LobbyWire, manifest: unknown): void {
    const payload = new TextEncoder().encode(JSON.stringify({ t: 'catalog', m: manifest }));
    if (payload.length > LOBBY_MAX_MESSAGE_BYTES) return; // too big to share: skipped, never truncated
    const id = Math.floor(Math.random() * 0xffffffff);
    for (const chunk of frameMessage(id, payload)) wire.extended(LOBBY_EXT, chunk);
  }

  /** Send a catalog to everyone connected (optionally not back to the peer it came from). */
  broadcast(manifest: unknown, except?: LobbyWire): void {
    for (const w of this.ready) if (w !== except) this.sendTo(w, manifest);
  }
}
