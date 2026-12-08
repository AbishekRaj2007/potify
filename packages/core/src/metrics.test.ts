import { describe, expect, it } from 'vitest';
import { availabilityPct, percentile, summarizePlayEvents, summarizeSources } from './metrics';

describe('metrics', () => {
  it('percentiles', () => {
    expect(percentile([], 50)).toBeNull();
    expect(percentile([10, 20, 30, 40, 50], 50)).toBe(30);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
  });
  it('peer offload excludes cache hits; cache hit rate counts fully-cached plays', () => {
    const s = summarizePlayEvents([
      { sourceMix: { cache: 0, peers: 750, webseed: 250 }, ttfaMs: 400 },
      { sourceMix: { cache: 1000, peers: 0, webseed: 0 }, ttfaMs: 20 },
      { sourceMix: { cache: 0, peers: 0, webseed: 1000 }, ttfaMs: 1800, rebuffers: 2 },
    ]);
    expect(s.peerOffloadPct).toBeCloseTo(37.5);
    expect(s.cacheHitRate).toBeCloseTo(1 / 3);
    expect(s.rebufferCount).toBe(2);
    expect(s.ttfaP50).toBe(400);
  });
  it('availability counts backed-up tracks as available', () => {
    const rows = [
      { trackId: 'a', seeders: 0, capturedAt: 1 },
      { trackId: 'b', seeders: 0, capturedAt: 1 },
      { trackId: 'c', seeders: 2, capturedAt: 1 },
    ];
    expect(availabilityPct(rows, new Set(['a']))).toBeCloseTo(66.666, 1);
    expect(availabilityPct([], new Set())).toBeNull();
  });
});

describe('summarizeSources (played from)', () => {
  const mix = (cache: number, peers: number, webseed: number) => ({ cache, peers, webseed });

  it('splits web bytes by host, largest first, with shares that add up to 100', () => {
    const out = summarizeSources([
      {
        sourceMix: mix(0, 250, 500),
        webSources: { 'https://a.example': 200, 'https://b.example': 300 },
      },
      { sourceMix: mix(150, 0, 0) },
    ]);
    expect(out.map((s) => [s.kind, s.host, s.bytes])).toEqual([
      ['web', 'https://b.example', 300],
      ['peers', null, 250],
      ['web', 'https://a.example', 200],
      ['cache', null, 150],
    ]);
    expect(out.reduce((n, s) => n + s.pct, 0)).toBeCloseTo(100);
  });

  it('keeps web bytes from older entries (no host recorded) as one row, so totals still match', () => {
    const out = summarizeSources([
      { sourceMix: mix(0, 0, 100) }, // written before hosts were recorded
      { sourceMix: mix(0, 0, 100), webSources: { 'https://a.example': 60 } }, // 40 unattributed
    ]);
    expect(out).toEqual([
      { kind: 'web', host: null, bytes: 140, pct: 70 },
      { kind: 'web', host: 'https://a.example', bytes: 60, pct: 30 },
    ]);
  });

  it('is empty when nothing was downloaded or played', () => {
    expect(summarizeSources([])).toEqual([]);
    expect(summarizeSources([{ sourceMix: null }])).toEqual([]);
  });
});
