import { describe, expect, it, vi } from 'vitest';
import {
  LOBBY_EXT,
  LOBBY_MAX_MESSAGE_BYTES,
  LobbyNode,
  Reassembler,
  frameMessage,
  roomIdFromAddress,
  type LobbyWire,
} from './lobby';

const bytes = (n: number) => Uint8Array.from({ length: n }, (_, i) => i % 251);

describe('lobby framing', () => {
  it('round-trips messages of any size, in any chunk order', () => {
    for (const n of [0, 1, 100, 12_288, 12_289, 100_000]) {
      const payload = bytes(n);
      const chunks = frameMessage(7, payload);
      const r = new Reassembler();
      const shuffled = [...chunks].reverse();
      let out: Uint8Array | null = null;
      for (const c of shuffled) out = r.push(c) ?? out;
      expect(Array.from(out ?? [])).toEqual(Array.from(payload));
    }
  });

  it('rejects oversize messages and caps what a hostile peer can make us hold', () => {
    expect(() => frameMessage(1, bytes(LOBBY_MAX_MESSAGE_BYTES + 1))).toThrow();
    const r = new Reassembler();
    // many half-finished messages: only a few are kept, none ever completes
    for (let id = 1; id <= 50; id++)
      expect(r.push(frameMessage(id, bytes(30_000))[0] as Uint8Array)).toBeNull();
    // garbage and inconsistent headers are ignored
    expect(r.push(new Uint8Array(3))).toBeNull();
    const bad = frameMessage(99, bytes(10))[0] as Uint8Array;
    new DataView(bad.buffer).setUint16(6, 0);
    expect(r.push(bad)).toBeNull();
  });

  it('the same network address always gives the same room, and different networks differ', async () => {
    expect(await roomIdFromAddress('203.0.113.7')).toBe(await roomIdFromAddress(' 203.0.113.7 '));
    expect(await roomIdFromAddress('203.0.113.7')).not.toBe(await roomIdFromAddress('203.0.113.8'));
    expect(await roomIdFromAddress('203.0.113.7')).toMatch(/^[0-9a-f]{32}$/);
    expect(await roomIdFromAddress('203.0.113.7')).not.toContain('203');
  });
});

/** A fake pair of wires that deliver extension messages to each other. */
type Ext = { onExtendedHandshake(): void; onMessage(b: Uint8Array): void };
interface FakeWire {
  ext: Ext | null;
  peer: FakeWire | null;
  closeCb: (() => void) | null;
  use(E: new (w: unknown) => Ext): void;
  extended(name: string, data: Uint8Array): void;
  on(e: 'close', cb: () => void): void;
}
function wirePair() {
  const make = (): FakeWire => {
    const w: FakeWire = {
      ext: null,
      peer: null,
      closeCb: null,
      use(E) {
        w.ext = new E(w);
      },
      extended(name, data) {
        expect(name).toBe(LOBBY_EXT);
        w.peer?.ext?.onMessage(data);
      },
      on(_e, cb) {
        w.closeCb = cb;
      },
    };
    return w;
  };
  const a = make();
  const b = make();
  a.peer = b;
  b.peer = a;
  return {
    a,
    b,
    handshake: () => {
      a.ext?.onExtendedHandshake();
      b.ext?.onExtendedHandshake();
    },
  };
}

describe('LobbyNode', () => {
  it('sends known catalogs when a peer connects, and delivers them parsed', () => {
    const got = vi.fn();
    const big = {
      manifest: { tracks: Array.from({ length: 300 }, (_, i) => ({ i, t: 'x'.repeat(100) })) },
      signature: 'sig',
    };
    const alice = new LobbyNode({ getManifests: () => [big], onManifest: () => undefined });
    const bob = new LobbyNode({ getManifests: () => [], onManifest: (m) => got(m) });
    const { a, b, handshake } = wirePair();
    alice.attach(a as unknown as LobbyWire);
    bob.attach(b as unknown as LobbyWire);
    handshake();
    expect(got).toHaveBeenCalledWith(big);
    expect(alice.peerCount).toBe(1);
    a.closeCb?.();
    expect(alice.peerCount).toBe(0);
  });

  it('ignores malformed messages from a peer instead of throwing', () => {
    const got = vi.fn();
    const node = new LobbyNode({ getManifests: () => [], onManifest: got });
    const { a } = wirePair();
    node.attach(a as unknown as LobbyWire);
    const junk = frameMessage(1, new TextEncoder().encode('not json {{{'));
    for (const c of junk) a.ext?.onMessage(c);
    expect(got).not.toHaveBeenCalled();
  });
});
