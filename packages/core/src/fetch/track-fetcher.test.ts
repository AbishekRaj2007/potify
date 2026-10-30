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
});
