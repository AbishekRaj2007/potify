import { describe, expect, it, vi } from 'vitest';
import { TrackFetcher, type TrackCache, type TrackSession, type Transport } from './track-fetcher';
import { sha256Hex } from '../hash';
import { BlockedTrackError, IntegrityError, SwarmplayError } from '../result';
import { emptyBytesBySource, type CatalogTrack } from '../types';

const GOOD = new TextEncoder().encode('hello swarm');

async function mkTrack(over: Partial<CatalogTrack> = {}): Promise<CatalogTrack> {
  return {
    id: 't1',
    title: 'T',
    artist: 'A',
    durationS: 10,
    infohash: 'a'.repeat(40),
    sha256: await sha256Hex(GOOD),
    sizeBytes: GOOD.length,
    format: 'aac',
    bitrateKbps: 128,
    license: 'CC0',
    status: 'active',
    webSeedUrl: 'http://x/y.m4a',
    ...over,
  };
}

function session(
  data: Uint8Array,
  mix: Partial<ReturnType<typeof emptyBytesBySource>>,
  opts: { fail?: boolean; never?: boolean } = {},
): TrackSession {
  return {
    src: 'blob:x',
    ready: opts.never
      ? new Promise(() => undefined)
      : opts.fail
        ? Promise.reject(new Error('no peers'))
        : Promise.resolve(),
    bytes: () => ({ ...emptyBytesBySource(), ...mix }),
    completed: Promise.resolve(data),
    destroy: vi.fn(),
  };
}
const transport = (s: () => TrackSession): Transport => ({ open: vi.fn(async () => s()) });
const noCache = (): TrackCache & { stored: number } => {
  const c = {
    stored: 0,
    open: async () => null,
    store: async () => {
      c.stored++;
      return 'cached' as const;
    },
  };
  return c;
};

describe('TrackFetcher', () => {
  it('serves from cache first, with zero network bytes', async () => {
    const t = await mkTrack();
    const swarm = transport(() => session(GOOD, { peers: 1 }));
    const f = new TrackFetcher({
      cache: {
        open: async () => ({ src: 'blob:cache', sizeBytes: GOOD.length, dispose() {} }),
        store: async () => 'skipped',
      },
      swarm,
      isBlocked: () => false,
      sha256: sha256Hex,
    });
    const h = await f.fetch(t);
    expect(h.transport).toBe('cache');
    const r = await h.done;
    expect(r.sourceMix).toEqual({ cache: GOOD.length, peers: 0, webseed: 0 });
    expect(swarm.open).not.toHaveBeenCalled();
  });

  it('then peers (swarm), verifies sha256 and caches', async () => {
    const t = await mkTrack();
    const cache = noCache();
    const reports: unknown[] = [];
    const f = new TrackFetcher({
      cache,
      swarm: transport(() => session(GOOD, { peers: 7, webseed: 4 })),
      isBlocked: () => false,
      sha256: sha256Hex,
      onReport: (r) => reports.push(r),
    });
    const h = await f.fetch(t);
    expect(h.transport).toBe('swarm');
    h.markFirstAudio();
    const r = await h.done;
    expect(r).toMatchObject({
      verified: true,
      cached: 'cached',
      sourceMix: { peers: 7, webseed: 4, cache: 0 },
    });
    expect(cache.stored).toBe(1);
    expect(reports).toHaveLength(1);
  });

  it('counts time to first audio from markRequested for a song fetched ahead of time (gapless preroll)', async () => {
    const t = await mkTrack();
    let clock = 0;
    let finishDownload: (d: Uint8Array) => void = () => undefined;
    const s: TrackSession = {
      ...session(GOOD, { peers: GOOD.length }),
      completed: new Promise<Uint8Array>((resolve) => (finishDownload = resolve)),
    };
    const f = new TrackFetcher({
      cache: noCache(),
      swarm: transport(() => s),
      isBlocked: () => false,
      sha256: sha256Hex,
      now: () => clock,
    });
    const h = await f.fetch(t);
    clock = 15_000; // the previous song is still playing
    h.markRequested();
    clock = 15_200;
    h.markFirstAudio();
    h.markRequested(); // too late to move the clock: first audio is already recorded
    finishDownload(GOOD);
    expect((await h.done).ttfaMs).toBe(200);
  });

  it('reports peer bytes by connection path when the transport measures it', async () => {
    const t = await mkTrack();
    const f = new TrackFetcher({
      cache: noCache(),
      swarm: transport(() => ({
        ...session(GOOD, { peers: GOOD.length }),
        peerPathBytes: () => ({ lan: 4, direct: GOOD.length - 4 }),
      })),
      isBlocked: () => false,
      sha256: sha256Hex,
    });
    const r = await (await f.fetch(t)).done;
    expect(r.peerPaths).toEqual({ lan: 4, direct: GOOD.length - 4 });
  });

  it('falls back to HTTP web seed when the swarm cannot start', async () => {
    const t = await mkTrack();
    const f = new TrackFetcher({
      cache: noCache(),
      swarm: transport(() => session(GOOD, {}, { fail: true })),
      http: transport(() => session(GOOD, { webseed: GOOD.length })),
      isBlocked: () => false,
      sha256: sha256Hex,
    });
    const h = await f.fetch(t);
    expect(h.transport).toBe('http');
    expect((await h.done).sourceMix.webseed).toBe(GOOD.length);
  });

  it('falls back to HTTP when the swarm is too slow to become ready', async () => {
    const t = await mkTrack();
    const f = new TrackFetcher({
      cache: noCache(),
      swarm: transport(() => session(GOOD, {}, { never: true })),
      http: transport(() => session(GOOD, { webseed: 1 })),
      isBlocked: () => false,
      sha256: sha256Hex,
      swarmReadyTimeoutMs: 20,
    });
    expect((await f.fetch(t)).transport).toBe('http');
  });

  it('detects corrupted data (sha256 mismatch) and retries from the web seed', async () => {
    const t = await mkTrack();
    const cache = noCache();
    const bad = new TextEncoder().encode('hello swarn');
    const f = new TrackFetcher({
      cache,
      swarm: transport(() => session(bad, { peers: bad.length })),
      http: transport(() => session(GOOD, { webseed: GOOD.length })),
      isBlocked: () => false,
      sha256: sha256Hex,
    });
    const r = await (await f.fetch(t)).done;
    expect(r.integrityRetries).toBe(1);
    expect(r.verified).toBe(true);
    expect(cache.stored).toBe(1);
  });

  it('never caches data that fails verification twice', async () => {
    const t = await mkTrack();
    const cache = noCache();
    const bad = new TextEncoder().encode('corrupt');
    const f = new TrackFetcher({
      cache,
      swarm: transport(() => session(bad, {})),
      http: transport(() => session(bad, {})),
      isBlocked: () => false,
      sha256: sha256Hex,
    });
    await expect((await f.fetch(t)).done).rejects.toBeInstanceOf(IntegrityError);
    expect(cache.stored).toBe(0);
  });

  it('with mirrors, skips a web source that served bad bytes and verifies the next one', async () => {
    const t = await mkTrack({
      webSeedUrl: 'https://a/s.m4a',
      mirrors: ['https://b/s.m4a', 'https://c/s.m4a'],
    });
    const cache = noCache();
    const bad = new TextEncoder().encode('tampered');
    const excluded: string[][] = [];
    // The primary serves the wrong file; the transport reports which source the bytes came from.
    const http: Transport = {
      open: vi.fn(async (_t, opts) => {
        const skip = [...(opts.exclude ?? [])];
        excluded.push(skip);
        const from = ['https://a/s.m4a', 'https://b/s.m4a'].find((u) => !skip.includes(u));
        return {
          ...session(from === 'https://a/s.m4a' ? bad : GOOD, { webseed: 1 }),
          origin: () => from ?? null,
        };
      }),
    };
    const f = new TrackFetcher({
      cache,
      swarm: transport(() => session(bad, { peers: 1 })),
      http,
      isBlocked: () => false,
      sha256: sha256Hex,
    });
    const r = await (await f.fetch(t)).done;
    expect(r.verified).toBe(true);
    expect(r.integrityRetries).toBe(2);
    expect(excluded).toEqual([[], ['https://a/s.m4a']]);
    expect(cache.stored).toBe(1);
  });

  it('with mirrors, still fails (and caches nothing) when every source is bad', async () => {
    const t = await mkTrack({ webSeedUrl: 'https://a/s', mirrors: ['https://b/s'] });
    const cache = noCache();
    const bad = new TextEncoder().encode('bad');
    let n = 0;
    const http: Transport = {
      open: vi.fn(async () => {
        const from = n++ === 0 ? 'https://a/s' : 'https://b/s';
        return { ...session(bad, {}), origin: () => from };
      }),
    };
    const f = new TrackFetcher({
      cache,
      swarm: transport(() => session(bad, {})),
      http,
      isBlocked: () => false,
      sha256: sha256Hex,
    });
    await expect((await f.fetch(t)).done).rejects.toBeInstanceOf(IntegrityError);
    expect(cache.stored).toBe(0);
  });

  it('uses HTTP for a song whose only web sources are mirrors', async () => {
    const t = await mkTrack({ webSeedUrl: null, mirrors: ['https://m/s.m4a'] });
    const f = new TrackFetcher({
      cache: noCache(),
      swarm: transport(() => session(GOOD, {}, { fail: true })),
      http: transport(() => session(GOOD, { webseed: 1 })),
      isBlocked: () => false,
      sha256: sha256Hex,
      swarmReadyTimeoutMs: 20,
    });
    expect((await f.fetch(t)).transport).toBe('http');
  });

  it('reports web-seed bytes per host, summed across every session that ran', async () => {
    const t = await mkTrack();
    const bad = new TextEncoder().encode('hello swarn');
    const f = new TrackFetcher({
      cache: noCache(),
      swarm: transport(() => ({
        ...session(bad, { webseed: 5 }),
        webBytes: () => ({ 'https://a.example': 5 }),
      })),
      http: transport(() => ({
        ...session(GOOD, { webseed: 11 }),
        webBytes: () => ({ 'https://a.example': 1, 'https://b.example': 10 }),
      })),
      isBlocked: () => false,
      sha256: sha256Hex,
    });
    const r = await (await f.fetch(t)).done;
    expect(r.webSources).toEqual({ 'https://a.example': 6, 'https://b.example': 10 });
  });

  it('refuses blocked hashes (catalog status or ban list)', async () => {
    const t = await mkTrack();
    const f = new TrackFetcher({
      cache: noCache(),
      swarm: transport(() => session(GOOD, {})),
      isBlocked: (h) => h === t.sha256,
      sha256: sha256Hex,
    });
    await expect(f.fetch(t)).rejects.toBeInstanceOf(BlockedTrackError);
    const f2 = new TrackFetcher({ cache: noCache(), isBlocked: () => false, sha256: sha256Hex });
    await expect(f2.fetch({ ...t, status: 'blocked' })).rejects.toBeInstanceOf(BlockedTrackError);
  });

  it('reports "unavailable" when nothing can serve the track', async () => {
    const t = await mkTrack({ webSeedUrl: null });
    const f = new TrackFetcher({
      cache: noCache(),
      swarm: transport(() => session(GOOD, {}, { fail: true })),
      isBlocked: () => false,
      sha256: sha256Hex,
    });
    await expect(f.fetch(t)).rejects.toBeInstanceOf(SwarmplayError);
  });

  it('prefetch is a no-op for cached tracks and warms the swarm otherwise', async () => {
    const t = await mkTrack();
    const prefetch = vi.fn(async () => undefined);
    const swarm: Transport = { open: vi.fn(), prefetch };
    const f = new TrackFetcher({
      cache: noCache(),
      swarm,
      isBlocked: () => false,
      sha256: sha256Hex,
    });
    await f.prefetch(t, new AbortController().signal);
    expect(prefetch).toHaveBeenCalledTimes(1);
    const dispose = vi.fn();
    const f2 = new TrackFetcher({
      cache: {
        open: async () => ({ src: 'x', sizeBytes: 1, dispose }),
        store: async () => 'skipped',
      },
      swarm,
      isBlocked: () => false,
      sha256: sha256Hex,
    });
    await f2.prefetch(t, new AbortController().signal);
    expect(prefetch).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalled();
  });

  describe('torrent-free peer path (rtc)', () => {
    const base = async (extra: Partial<ConstructorParameters<typeof TrackFetcher>[0]>) => {
      const t = await mkTrack();
      return {
        t,
        f: new TrackFetcher({
          cache: noCache(),
          isBlocked: () => false,
          sha256: sha256Hex,
          ...extra,
        }),
      };
    };

    it('is tried first for a track with no web seed, and verified like any other source', async () => {
      const swarm = transport(() => session(GOOD, { peers: 1 }));
      const { t, f } = await base({
        rtc: transport(() => session(GOOD, { peers: 3 })),
        swarm,
      });
      const h = await f.fetch({ ...t, webSeedUrl: null });
      expect(h.transport).toBe('rtc');
      expect(await h.done).toMatchObject({ verified: true, sourceMix: { peers: 3 } });
      expect(swarm.open).not.toHaveBeenCalled();
    });

    it('is skipped for a track that has a web seed, unless torrents are known to be blocked', async () => {
      const rtc = transport(() => session(GOOD, { peers: 3 }));
      const swarm = transport(() => session(GOOD, { peers: 1 }));
      const a = await base({ rtc, swarm });
      expect((await a.f.fetch({ ...a.t, webSeedUrl: 'https://x/y.mp3' })).transport).toBe('swarm');
      const b = await base({ rtc, swarm, preferRtc: () => true });
      expect((await b.f.fetch({ ...b.t, webSeedUrl: 'https://x/y.mp3' })).transport).toBe('rtc');
    });

    it('falls through to the swarm when no peer answers', async () => {
      const rtc: Transport = {
        open: vi.fn(async () => {
          throw new Error('no peers');
        }),
      };
      const { t, f } = await base({ rtc, swarm: transport(() => session(GOOD, { peers: 2 })) });
      expect((await f.fetch({ ...t, webSeedUrl: null })).transport).toBe('swarm');
    });

    it('never caches bytes from a peer that sent the wrong file', async () => {
      const cache = noCache();
      const { t, f } = await base({
        cache,
        rtc: transport(() => session(new TextEncoder().encode('tampered'), { peers: 1 })),
      });
      const h = await f.fetch({ ...t, webSeedUrl: null });
      await expect(h.done).rejects.toThrow();
      expect(cache.stored).toBe(0);
    });
  });
});
