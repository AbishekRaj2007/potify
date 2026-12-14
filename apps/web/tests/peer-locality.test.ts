import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { linkOf, readLink, watchPeerLocality } from '../src/lib/p2p/peer-locality';
import type { WtTorrent, WtWire } from '../src/lib/p2p/wt-types';

/** An RTCPeerConnection that only answers getStats, with the given report entries. */
const pc = (entries: Array<Record<string, unknown>>) =>
  ({
    getStats: async () => new Map(entries.map((e) => [e.id as string, e])),
  }) as unknown as RTCPeerConnection;

const candidates = (local: string, remote: string) => [
  { id: 'L', type: 'local-candidate', candidateType: local, address: '192.0.2.1' },
  { id: 'R', type: 'remote-candidate', candidateType: remote, address: '198.51.100.7' },
];

describe('readLink', () => {
  it('follows the transport to its selected pair (Chrome)', async () => {
    const link = await readLink(
      pc([
        { id: 'T', type: 'transport', selectedCandidatePairId: 'P' },
        {
          id: 'P',
          type: 'candidate-pair',
          localCandidateId: 'L',
          remoteCandidateId: 'R',
          currentRoundTripTime: 0.0234,
        },
        ...candidates('host', 'host'),
      ]),
    );
    expect(link).toEqual({ path: 'lan', rttMs: 23 });
    expect(JSON.stringify(link)).not.toContain('192.0.2.1'); // no address leaves the stats
  });

  it('falls back to the nominated working pair (Firefox) and spots the relay', async () => {
    const link = await readLink(
      pc([
        {
          id: 'X',
          type: 'candidate-pair',
          state: 'failed',
          nominated: true,
          localCandidateId: 'L',
          remoteCandidateId: 'R',
        },
        {
          id: 'P',
          type: 'candidate-pair',
          state: 'succeeded',
          nominated: true,
          localCandidateId: 'L',
          remoteCandidateId: 'R',
        },
        ...candidates('relay', 'srflx'),
      ]),
    );
    expect(link).toEqual({ path: 'relay', rttMs: null });
  });

  it('is unknown before a pair is chosen', async () => {
    expect(await readLink(pc(candidates('host', 'host')))).toEqual({
      path: 'unknown',
      rttMs: null,
    });
  });
});

describe('watchPeerLocality measureNow', () => {
  // Node has no RTCPeerConnection; the watcher only needs `instanceof` to pass and getStats to answer.
  class FakePc {
    constructor(private readonly stats: () => Promise<Map<string, unknown>>) {}
    getStats() {
      return this.stats();
    }
  }
  beforeEach(() => vi.stubGlobal('RTCPeerConnection', FakePc));
  afterEach(() => vi.unstubAllGlobals());

  const lanStats = async () =>
    new Map<string, unknown>(
      [
        { id: 'T', type: 'transport', selectedCandidatePairId: 'P' },
        {
          id: 'P',
          type: 'candidate-pair',
          localCandidateId: 'L',
          remoteCandidateId: 'R',
          currentRoundTripTime: 0.0234,
        },
        ...candidates('host', 'host'),
      ].map((e) => [e.id, e]),
    );

  function torrent(stats: () => Promise<Map<string, unknown>>) {
    const wire = { downloadSpeed: () => 0, downloaded: 1000 } as unknown as WtWire;
    const removePeer = vi.fn();
    const t = {
      destroyed: false,
      done: false,
      removePeer,
      _peers: new Map([['a', { id: 'a', type: 'webrtc', wire, conn: { _pc: new FakePc(stats) } }]]),
    } as unknown as WtTorrent;
    return { t, wire, removePeer };
  }

  it('measures every peer once, without letting anyone go, and remembers the link', async () => {
    const { t, wire, removePeer } = torrent(lanStats);
    const onPath = vi.fn();
    const ac = new AbortController();
    const { measureNow } = watchPeerLocality(t, ac.signal, 0, onPath);
    await measureNow();
    ac.abort();
    expect(onPath).toHaveBeenCalledWith(wire, 'lan');
    expect(linkOf(wire)).toEqual({ path: 'lan', rttMs: 23 });
    expect(removePeer).not.toHaveBeenCalled();
  });

  it('gives up after a second if the stats never come', async () => {
    const { t } = torrent(() => new Promise(() => undefined));
    const ac = new AbortController();
    const { measureNow } = watchPeerLocality(t, ac.signal, 0);
    const started = Date.now();
    await measureNow();
    ac.abort();
    expect(Date.now() - started).toBeLessThan(1500);
  });
});
