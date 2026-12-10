import { describe, expect, it } from 'vitest';
import { checkOneSource, checkSources, riskOf } from '../src/dashboard/source-check';
import type { SeedTrack } from '../src/seed-file';

const track = (over: Partial<SeedTrack>): SeedTrack => ({
  id: '1',
  slug: 's',
  title: 'T',
  artist: 'A',
  durationS: 1,
  format: 'aac',
  bitrateKbps: 128,
  license: 'CC0-1.0',
  licenseUrl: 'https://x',
  sourceUrl: 'https://x',
  file: 'f.m4a',
  infohash: null,
  sha256: 'a'.repeat(64),
  sizeBytes: 1000,
  torrentUrl: null,
  webSeedUrl: null,
  ...over,
});

/** A fake network: each URL answers with a status and size, or throws. */
const net = (plan: Record<string, { status: number; size?: number } | 'down' | 'hang'>) =>
  (async (url: string, init?: RequestInit) => {
    const p = plan[url];
    if (p === 'down' || p === undefined) throw new TypeError('fetch failed');
    if (p === 'hang')
      return new Promise<Response>((_, reject) =>
        init?.signal?.addEventListener('abort', () =>
          reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' })),
        ),
      );
    return new Response(null, {
      status: p.status,
      headers: p.size ? { 'content-length': String(p.size) } : {},
    });
  }) as typeof fetch;

describe('source health check', () => {
  it('classifies how exposed a song is', () => {
    expect(riskOf(0)).toBe('unplayable');
    expect(riskOf(1)).toBe('single-source');
    expect(riskOf(3)).toBe('ok');
  });

  it('a link only counts as working with a 2xx answer and the catalog size', async () => {
    const f = net({
      'https://ok/a': { status: 200, size: 1000 },
      'https://wrong/a': { status: 200, size: 999 },
      'https://gone/a': { status: 404 },
    });
    expect((await checkOneSource('https://ok/a', 1000, f, 1000)).ok).toBe(true);
    expect(await checkOneSource('https://wrong/a', 1000, f, 1000)).toMatchObject({
      ok: false,
      problem: 'size 999 B, catalog says 1000 B',
    });
    expect(await checkOneSource('https://gone/a', 1000, f, 1000)).toMatchObject({
      ok: false,
      problem: 'HTTP 404',
    });
    expect(await checkOneSource('https://down/a', 1000, f, 1000)).toMatchObject({
      ok: false,
      problem: 'not reachable',
    });
  });

  it('gives up on a link that hangs', async () => {
    const r = await checkOneSource('https://slow/a', 1000, net({ 'https://slow/a': 'hang' }), 30);
    expect(r).toMatchObject({ ok: false, problem: 'timed out' });
  });

  it('checks every link of every song and lists the most exposed songs first', async () => {
    const tracks = [
      track({
        title: 'Safe',
        webSeedUrl: 'https://p/1',
        mirrors: ['https://m/1'],
      }),
      track({ title: 'Fragile', webSeedUrl: 'https://p/2', mirrors: ['https://m/2'] }),
      track({ title: 'Gone', webSeedUrl: 'https://p/3' }),
    ];
    const f = net({
      'https://p/1': { status: 200, size: 1000 },
      'https://m/1': { status: 200 },
      'https://p/2': 'down',
      'https://m/2': { status: 200, size: 1000 },
      'https://p/3': { status: 503 },
    });
    const out = await checkSources(tracks, f, { timeoutMs: 500 });
    expect(out.map((s) => [s.title, s.working, s.risk])).toEqual([
      ['Gone', 0, 'unplayable'],
      ['Fragile', 1, 'single-source'],
      ['Safe', 2, 'ok'],
    ]);
    expect(out[2]?.sources.map((s) => s.role)).toEqual(['primary', 'mirror']);
  });

  it('never runs more requests at once than the limit', async () => {
    let inFlight = 0;
    let peak = 0;
    const f = (async () => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 10));
      inFlight--;
      return new Response(null);
    }) as typeof fetch;
    const tracks = Array.from({ length: 6 }, (_, i) =>
      track({ webSeedUrl: `https://p/${i}`, mirrors: [`https://m/${i}`] }),
    );
    await checkSources(tracks, f, { concurrency: 3 });
    expect(peak).toBe(3);
  });
});
