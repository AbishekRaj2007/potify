import {
  loadSourceHealth,
  noteSourceFailed,
  noteSourceLoaded,
  noteSourceStart,
  rankHttps,
  sourceHealth,
} from '../src/player/source-health';
import { toPlayerTrack } from '../src/player/source';
import type { CatalogTrack } from '@swarmplay/core';

const A = 'https://a.example/x.m4a';
const B = 'https://b.example/x.m4a';

/** In-memory stand-in for the phone's key-value storage. */
const memKv = (initial: Record<string, string> = {}) => {
  const m = new Map(Object.entries(initial));
  return {
    m,
    getItem: async (k: string) => m.get(k) ?? null,
    setItem: async (k: string, v: string) => void m.set(k, v),
  };
};

describe('phone source health', () => {
  afterEach(() => jest.useRealTimers());

  it('keeps publisher order until it knows something, then puts the faster host first', async () => {
    await loadSourceHealth(memKv());
    expect(rankHttps([A, B], 0)).toEqual([A, B]);
    noteSourceStart(A, 0);
    noteSourceLoaded(A, 900);
    noteSourceStart(B, 0);
    noteSourceLoaded(B, 150);
    expect(rankHttps([A, B], 1000)).toEqual([B, A]);
  });

  it('a host that just failed goes last, and the player is handed the best source first', async () => {
    await loadSourceHealth(memKv());
    noteSourceFailed(A, 1000);
    expect(rankHttps([A, B], 2000)).toEqual([B, A]);
    const t = {
      infohash: 'h',
      sha256: 's',
      title: 'T',
      artist: 'A',
      durationS: 1,
      format: 'aac',
      webSeedUrl: A,
      mirrors: [B],
    } as unknown as CatalogTrack;
    expect(toPlayerTrack(t, null, (u) => rankHttps(u, 2000))).toMatchObject({
      url: B,
      alternates: [A],
    });
  });

  it('ignores saved files and loads it never saw start', async () => {
    await loadSourceHealth(memKv());
    noteSourceStart('file:///data/x.m4a', 0);
    noteSourceLoaded('file:///data/x.m4a', 10);
    noteSourceLoaded(A, 10); // no start recorded
    noteSourceFailed('file:///data/x.m4a', 10);
    expect(sourceHealth().snapshot()).toEqual({});
  });

  it('saves the record a moment later and reads it back, dropping invalid rows', async () => {
    jest.useFakeTimers();
    const kv = memKv();
    await loadSourceHealth(kv);
    noteSourceFailed(A, 5);
    noteSourceFailed(A, 6);
    jest.advanceTimersByTime(2500);
    await Promise.resolve();
    const saved = JSON.parse(kv.m.get('sourceStats') ?? '{}');
    expect(saved['https://a.example']).toMatchObject({ failures: 2, consecutiveFailures: 2 });

    await loadSourceHealth(
      memKv({ sourceStats: JSON.stringify({ ...saved, 'not a host': { successes: 1 } }) }),
    );
    expect(Object.keys(sourceHealth().snapshot())).toEqual(['https://a.example']);
    await loadSourceHealth(memKv({ sourceStats: '{broken' }));
    expect(sourceHealth().snapshot()).toEqual({});
  });
});
