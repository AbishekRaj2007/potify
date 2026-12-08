import { describe, expect, it } from 'vitest';
import { createHttpTransport } from './http-transport';
import { memoryStatsStore, recordFailure, recordSuccess } from './source-score';
import type { CatalogTrack } from '../types';

const track = { id: 't', webSeedUrl: 'http://x/a.m4a' } as CatalogTrack;

describe('http transport', () => {
  it('downloads the file and counts bytes as web seed', async () => {
    const body = new Uint8Array([1, 2, 3, 4, 5]);
    const f = (async (_u: string, init?: RequestInit) =>
      init?.method === 'HEAD'
        ? new Response(null, { status: 200 })
        : new Response(body)) as typeof fetch;
    const s = await createHttpTransport(f).open(track, { signal: new AbortController().signal });
    await s.ready;
    expect(s.src).toBe('http://x/a.m4a');
    expect(Array.from(await s.completed)).toEqual([1, 2, 3, 4, 5]);
    expect(s.bytes().webseed).toBe(5);
  });
  it('rejects ready when the origin is missing', async () => {
    const f = (async () => new Response(null, { status: 404 })) as typeof fetch;
    const s = await createHttpTransport(f).open(track, { signal: new AbortController().signal });
    await expect(s.ready).rejects.toThrow(/unavailable/i);
    await s.completed.catch(() => undefined);
  });
  it('refuses a track without a web seed', async () => {
    await expect(
      createHttpTransport().open(
        { ...track, webSeedUrl: null },
        { signal: new AbortController().signal },
      ),
    ).rejects.toThrow();
  });

  describe('several sources (primary + mirrors)', () => {
    const multi = {
      id: 't',
      webSeedUrl: 'https://a/s.m4a',
      mirrors: ['https://b/s.m4a', 'https://c/s.m4a'],
    } as CatalogTrack;
    const body = new Uint8Array([9, 8, 7]);
    /** A fake network where `down` sources refuse HEAD and `broken` sources fail the GET. */
    const net = (down: string[], broken: string[] = []) => {
      const calls: string[] = [];
      const f = (async (u: string, init?: RequestInit) => {
        calls.push(`${init?.method ?? 'GET'} ${u}`);
        if (init?.method === 'HEAD')
          return new Response(null, { status: down.includes(u) ? 503 : 200 });
        if (broken.includes(u)) throw new TypeError('connection reset');
        return new Response(body);
      }) as typeof fetch;
      return { f, calls };
    };
    const open = (f: typeof fetch, exclude?: Set<string>) =>
      createHttpTransport(f, { probeTimeoutMs: 50 }).open(multi, {
        signal: new AbortController().signal,
        exclude,
      });

    it('streams from the first source that answers, skipping a dead primary', async () => {
      const { f } = net(['https://a/s.m4a']);
      const s = await open(f);
      await s.ready;
      expect(s.src).toBe('https://b/s.m4a');
      expect(Array.from(await s.completed)).toEqual([9, 8, 7]);
      expect(s.origin?.()).toBe('https://b/s.m4a');
    });

    it('moves the full download to the next source when one breaks mid-way', async () => {
      const { f } = net([], ['https://a/s.m4a']);
      const s = await open(f);
      await s.ready;
      expect(s.src).toBe('https://a/s.m4a');
      expect(Array.from(await s.completed)).toEqual([9, 8, 7]);
      expect(s.origin?.()).toBe('https://b/s.m4a');
      expect(s.webBytes?.()).toEqual({ 'https://b': 3 }); // credited to the host that delivered
    });

    it('gives up a source that hangs after the probe timeout', async () => {
      const f = (async (u: string, init?: RequestInit) => {
        if (u === 'https://a/s.m4a')
          return new Promise<Response>((_, reject) =>
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
          );
        return init?.method === 'HEAD' ? new Response(null) : new Response(body);
      }) as typeof fetch;
      const s = await open(f);
      await s.ready;
      expect(s.src).toBe('https://b/s.m4a');
      await s.completed;
    });

    it('never uses an excluded source (one that served bad bytes)', async () => {
      const { f, calls } = net([]);
      const s = await open(f, new Set(['https://a/s.m4a']));
      await s.ready;
      await s.completed;
      expect(s.src).toBe('https://b/s.m4a');
      expect(calls.some((c) => c.includes('https://a/'))).toBe(false);
    });

    it('rejects ready only when every source is down', async () => {
      const { f } = net(['https://a/s.m4a', 'https://b/s.m4a', 'https://c/s.m4a']);
      const s = await open(f);
      await expect(s.ready).rejects.toThrow(/none of 3 sources/);
      await expect(s.completed).rejects.toThrow();
    });

    it('plays a song that only has mirrors', async () => {
      const { f } = net([]);
      const s = await createHttpTransport(f).open(
        { id: 't', webSeedUrl: null, mirrors: ['https://m/s.m4a'] } as CatalogTrack,
        { signal: new AbortController().signal },
      );
      await s.ready;
      expect(s.src).toBe('https://m/s.m4a');
    });
  });

  describe("choosing by this device's health record", () => {
    const t = {
      id: 't',
      webSeedUrl: 'https://a.example/s.m4a',
      mirrors: ['https://b.example/s.m4a'],
    } as CatalogTrack;
    const ok = (async (_u: string, init?: RequestInit) =>
      init?.method === 'HEAD'
        ? new Response(null)
        : new Response(new Uint8Array([1]))) as typeof fetch;

    it('streams from a mirror known to be faster, even though it is not the primary', async () => {
      const stats = memoryStatsStore({
        'https://a.example': recordSuccess(undefined, 900),
        'https://b.example': recordSuccess(undefined, 40),
      });
      const s = await createHttpTransport(ok, { stats }).open(t, {
        signal: new AbortController().signal,
      });
      await s.ready;
      expect(s.src).toBe('https://b.example/s.m4a');
      await s.completed;
    });

    it('skips a host that just failed until its cooldown ends', async () => {
      const stats = memoryStatsStore({ 'https://a.example': recordFailure(undefined, Date.now()) });
      const s = await createHttpTransport(ok, { stats }).open(t, {
        signal: new AbortController().signal,
      });
      await s.ready;
      expect(s.src).toBe('https://b.example/s.m4a');
      await s.completed;
    });

    it('records probe successes and failures per host', async () => {
      const stats = memoryStatsStore();
      const f = (async (u: string, init?: RequestInit) =>
        init?.method === 'HEAD'
          ? new Response(null, { status: u.includes('a.example') ? 503 : 200 })
          : new Response(new Uint8Array([1]))) as typeof fetch;
      const s = await createHttpTransport(f, { stats }).open(t, {
        signal: new AbortController().signal,
      });
      await s.ready;
      await s.completed;
      expect(stats.snapshot()['https://a.example']).toMatchObject({ failures: 1, successes: 0 });
      expect(stats.snapshot()['https://b.example']).toMatchObject({ failures: 0, successes: 1 });
    });

    it('records a download that breaks as a failure of that host', async () => {
      const stats = memoryStatsStore();
      const f = (async (u: string, init?: RequestInit) => {
        if (init?.method === 'HEAD') return new Response(null);
        if (u.includes('a.example')) throw new TypeError('reset');
        return new Response(new Uint8Array([1]));
      }) as typeof fetch;
      const s = await createHttpTransport(f, { stats }).open(t, {
        signal: new AbortController().signal,
      });
      await s.completed;
      expect(stats.snapshot()['https://a.example']).toMatchObject({ successes: 1, failures: 1 });
    });
  });
});
