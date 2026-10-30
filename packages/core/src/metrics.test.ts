import { describe, expect, it } from 'vitest';
import { availabilityPct, percentile, summarizePlayEvents } from './metrics';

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
