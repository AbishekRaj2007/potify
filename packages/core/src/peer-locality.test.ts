import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  LOCALITY_DEFAULTS,
  compareLinks,
  pathFromCandidates,
  peersToDrop,
  playbackSafeBps,
  summarizePeerPaths,
  addBytesByPath,
  type PeerLink,
  type PeerPath,
} from './peer-locality';

const link = (id: string, over: Partial<PeerLink> = {}): PeerLink => ({
  id,
  path: 'direct',
  rttMs: 40,
  downloadBps: 0,
  downloadedBytes: 0,
  ...over,
});

describe('pathFromCandidates', () => {
  it('names the path from the ICE candidate types', () => {
    expect(pathFromCandidates('host', 'host')).toBe('lan');
    expect(pathFromCandidates('srflx', 'host')).toBe('direct');
    expect(pathFromCandidates('prflx', 'srflx')).toBe('direct');
    expect(pathFromCandidates('relay', 'host')).toBe('relay');
    expect(pathFromCandidates('host', 'relay')).toBe('relay');
    expect(pathFromCandidates(undefined, 'host')).toBe('unknown');
    expect(pathFromCandidates('weird', 'host')).toBe('unknown');
  });
});

describe('compareLinks', () => {
  it('orders LAN, direct, unknown, relay, then by round-trip time, then by speed', () => {
    const sorted = [
      link('relay', { path: 'relay', rttMs: 5 }),
      link('far', { rttMs: 300 }),
      link('unmeasured', { rttMs: null }),
      link('near', { rttMs: 20 }),
      link('lan', { path: 'lan', rttMs: 90 }),
      link('mystery', { path: 'unknown' }),
    ].sort(compareLinks);
    expect(sorted.map((l) => l.id)).toEqual([
      'lan',
      'near',
      'far',
      'unmeasured',
      'mystery',
      'relay',
    ]);
  });
});

describe('peersToDrop', () => {
  it('lets relayed peers go once four direct peers are delivering', () => {
    const direct = ['a', 'b', 'c', 'd'].map((id) =>
      link(id, { downloadedBytes: 1000, downloadBps: 500 }),
    );
    const r = link('r', { path: 'relay', downloadedBytes: 1000, downloadBps: 100 });
    expect(peersToDrop([...direct, r])).toEqual(['r']);
    expect(peersToDrop([...direct.slice(0, 3), r])).toEqual([]); // a small swarm keeps its relay
  });

  it('keeps relayed peers until the close peers alone can feed playback', () => {
    const links = [
      link('a', { downloadedBytes: 1000, downloadBps: 30_000 }),
      link('b', { downloadedBytes: 1000, downloadBps: 30_000 }),
      link('r', { path: 'relay', downloadedBytes: 1000, downloadBps: 20_000 }),
    ];
    const opts = { ...LOCALITY_DEFAULTS, keepFastest: 0, minUseful: 2 };
    expect(peersToDrop(links, { ...opts, neededBps: 80_000 })).toEqual([]);
    expect(peersToDrop(links, { ...opts, neededBps: 60_000 })).toEqual(['r']);
    expect(playbackSafeBps(4_000_000, 200)).toBe(40_000);
    expect(playbackSafeBps(4_000_000, 0)).toBe(0);
  });

  it('keeps relayed peers while they are needed', () => {
    const links = [
      link('a', { downloadedBytes: 1000 }),
      link('r1', { path: 'relay', downloadedBytes: 1000 }),
      link('r2', { path: 'relay' }),
    ];
    expect(peersToDrop(links)).toEqual([]); // only one direct peer has sent anything
  });

  it('never drops a fast relayed peer or a LAN peer', () => {
    const links = [
      link('a', { downloadedBytes: 1, downloadBps: 10 }),
      link('b', { downloadedBytes: 1, downloadBps: 10 }),
      link('r', { path: 'relay', downloadedBytes: 1, downloadBps: 9000 }),
    ];
    expect(peersToDrop(links, { ...LOCALITY_DEFAULTS, minUseful: 2 })).toEqual([]);
    const many = Array.from({ length: 12 }, (_, i) => link(`l${i}`, { path: 'lan', rttMs: 300 }));
    expect(peersToDrop(many)).toEqual([]);
  });

  it('above the cap, the worst-connected peers make room', () => {
    const links = Array.from({ length: 10 }, (_, i) => link(`p${i}`, { rttMs: 10 * (i + 1) }));
    expect(peersToDrop(links)).toEqual(['p8', 'p9']);
  });

  it('property: never drops LAN or the fastest, and leaves at most maxPeers unless protected ones exceed it', () => {
    const paths: PeerPath[] = ['lan', 'direct', 'relay', 'unknown'];
    const arb = fc.uniqueArray(
      fc.record({
        id: fc.string({ minLength: 1, maxLength: 6 }),
        path: fc.constantFrom(...paths),
        rttMs: fc.option(fc.integer({ min: 1, max: 1000 }), { nil: null }),
        downloadBps: fc.integer({ min: 0, max: 10_000 }),
        downloadedBytes: fc.integer({ min: 0, max: 10_000 }),
      }),
      { selector: (l) => l.id, maxLength: 30 },
    );
    fc.assert(
      fc.property(arb, (links) => {
        const drop = new Set(peersToDrop(links));
        const fastest = [...links]
          .filter((l) => l.downloadBps > 0)
          .sort((a, b) => b.downloadBps - a.downloadBps || compareLinks(a, b))
          .slice(0, LOCALITY_DEFAULTS.keepFastest);
        for (const l of links) if (l.path === 'lan') expect(drop.has(l.id)).toBe(false);
        for (const l of fastest) expect(drop.has(l.id)).toBe(false);
        const left = links.length - drop.size;
        const protectedCount = links.filter(
          (l) => l.path === 'lan' || fastest.some((f) => f.id === l.id),
        ).length;
        expect(left).toBeLessThanOrEqual(Math.max(LOCALITY_DEFAULTS.maxPeers, protectedCount));
        // Relays are only dropped when enough direct peers deliver, or to get under the cap.
        const useful = links.filter(
          (l) => (l.path === 'lan' || l.path === 'direct') && l.downloadedBytes > 0,
        ).length;
        if (useful < LOCALITY_DEFAULTS.minUseful && links.length <= LOCALITY_DEFAULTS.maxPeers)
          expect(drop.size).toBe(0);
      }),
    );
  });

  it('property: under the cap, a peer is let go only if it is relayed and the close peers can feed playback', () => {
    const paths: PeerPath[] = ['lan', 'direct', 'relay', 'unknown'];
    const arb = fc.record({
      links: fc.uniqueArray(
        fc.record({
          id: fc.string({ minLength: 1, maxLength: 6 }),
          path: fc.constantFrom(...paths),
          rttMs: fc.option(fc.integer({ min: 1, max: 1000 }), { nil: null }),
          downloadBps: fc.integer({ min: 0, max: 100_000 }),
          downloadedBytes: fc.integer({ min: 0, max: 10_000 }),
        }),
        { selector: (l) => l.id, maxLength: LOCALITY_DEFAULTS.maxPeers },
      ),
      neededBps: fc.integer({ min: 0, max: 300_000 }),
    });
    fc.assert(
      fc.property(arb, ({ links, neededBps }) => {
        const dropped = peersToDrop(links, { ...LOCALITY_DEFAULTS, neededBps });
        const close = links.filter((l) => l.path === 'lan' || l.path === 'direct');
        const closeBps = close.reduce((sum, l) => sum + l.downloadBps, 0);
        const useful = close.filter((l) => l.downloadedBytes > 0).length;
        for (const id of dropped) {
          expect(links.find((l) => l.id === id)?.path).toBe('relay');
          expect(closeBps).toBeGreaterThanOrEqual(neededBps);
          expect(useful).toBeGreaterThanOrEqual(LOCALITY_DEFAULTS.minUseful);
        }
      }),
    );
  });
});

describe('summarizePeerPaths', () => {
  it('splits peer bytes by path and keeps the unmeasured rest as unknown', () => {
    const shares = summarizePeerPaths([
      { sourceMix: { peers: 1000 }, peerPaths: { lan: 600, relay: 100 } },
      { sourceMix: { peers: 500 } }, // an older entry, or the Nostr transport
      { sourceMix: null },
    ]);
    expect(shares).toEqual(
      [
        { path: 'lan', bytes: 600, pct: 40 },
        { path: 'unknown', bytes: 800, pct: (800 / 1500) * 100 },
        { path: 'relay', bytes: 100, pct: (100 / 1500) * 100 },
      ].sort((a, b) => b.bytes - a.bytes),
    );
    expect(shares.reduce((n, s) => n + s.pct, 0)).toBeCloseTo(100);
  });

  it('is empty with no peer bytes, and ignores negative or junk counts', () => {
    expect(summarizePeerPaths([{ sourceMix: { peers: 0 } }])).toEqual([]);
    expect(summarizePeerPaths([{ sourceMix: { peers: 10 }, peerPaths: { direct: -5 } }])).toEqual([
      { path: 'unknown', bytes: 10, pct: 100 },
    ]);
  });

  it('addBytesByPath adds positive counts only', () => {
    expect(addBytesByPath({ lan: 1 }, { lan: 2, relay: 0, direct: 3 })).toEqual({
      lan: 3,
      direct: 3,
    });
  });
});
