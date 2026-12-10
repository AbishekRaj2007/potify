import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  BASE_COOLDOWN_MS,
  MAX_COOLDOWN_MS,
  cooldownMs,
  emptyStats,
  inCooldown,
  memoryStatsStore,
  rankSources,
  recordFailure,
  recordSuccess,
  sourceKey,
  type SourceStats,
} from './source-score';

const A = 'https://a.example/s.m4a';
const B = 'https://b.example/s.m4a';
const C = 'https://c.example/s.m4a';
const key = (u: string) => sourceKey(u) as string;

describe('source health', () => {
  it('keys by origin, so every file on one host shares its health', () => {
    expect(sourceKey('https://a.example/x/1.mp3')).toBe(sourceKey('https://a.example/y/2.mp3'));
    expect(sourceKey('not a url')).toBeNull();
  });

  it('smooths latency with an EWMA and resets consecutive failures on success', () => {
    let s = recordSuccess(undefined, 100);
    expect(s.ewmaMs).toBe(100);
    s = recordSuccess(s, 200);
    expect(s.ewmaMs).toBeCloseTo(130);
    s = recordFailure(s, 0);
    expect(s.consecutiveFailures).toBe(1);
    s = recordSuccess(s, 100);
    expect(s).toMatchObject({ successes: 3, failures: 1, consecutiveFailures: 0 });
  });

  it('cools down longer after each consecutive failure, up to a cap', () => {
    let s: SourceStats = emptyStats();
    expect(cooldownMs(s)).toBe(0);
    s = recordFailure(s, 1000);
    expect(cooldownMs(s)).toBe(BASE_COOLDOWN_MS);
    s = recordFailure(s, 1000);
    expect(cooldownMs(s)).toBe(2 * BASE_COOLDOWN_MS);
    for (let i = 0; i < 20; i++) s = recordFailure(s, 1000);
    expect(cooldownMs(s)).toBe(MAX_COOLDOWN_MS);
    expect(inCooldown(s, 1000 + MAX_COOLDOWN_MS - 1)).toBe(true);
    expect(inCooldown(s, 1000 + MAX_COOLDOWN_MS)).toBe(false);
  });
});

describe('rankSources', () => {
  it('keeps the publisher order when nothing is known yet', () => {
    expect(rankSources([A, B, C], {}, 0)).toEqual([A, B, C]);
  });

  it('puts a faster known host first', () => {
    const stats = {
      [key(A)]: recordSuccess(undefined, 900),
      [key(B)]: recordSuccess(undefined, 80),
    };
    expect(rankSources([A, B], stats, 0)).toEqual([B, A]);
  });

  it('tries a host that just failed last, then forgives it after the cooldown', () => {
    const stats = {
      [key(A)]: recordFailure(recordSuccess(undefined, 10), 0),
      [key(B)]: recordSuccess(undefined, 3000), // known to be slow
    };
    expect(rankSources([A, B, C], stats, 1)).toEqual([C, B, A]);
    // after the cooldown its record (fast, but 1 of 2 attempts failed) beats a host that is always slow
    expect(rankSources([A, B], stats, BASE_COOLDOWN_MS + 1)).toEqual([A, B]);
  });

  it('ranks a flaky host below a steady one of the same speed', () => {
    let flaky = recordSuccess(undefined, 100);
    flaky = recordFailure(flaky, 0);
    flaky = recordSuccess(flaky, 100); // not cooling down any more, but 1 of 3 attempts failed
    const stats = { [key(A)]: flaky, [key(B)]: recordSuccess(undefined, 100) };
    expect(rankSources([A, B], stats, 0)).toEqual([B, A]);
  });

  it('lets the failure penalty be tuned (used by the simulator)', () => {
    let flaky = recordSuccess(undefined, 100);
    flaky = recordFailure(flaky, 0);
    flaky = recordSuccess(flaky, 100); // 1 of 3 failed, not cooling down
    const stats = { [key(A)]: flaky, [key(B)]: recordSuccess(undefined, 600) };
    expect(rankSources([A, B], stats, 0)).toEqual([B, A]); // default penalty: flakiness outweighs 500 ms
    expect(rankSources([A, B], stats, 0, { failurePenaltyMs: 300 })).toEqual([A, B]);
  });

  // ---- properties: hold for any history of successes and failures ----
  const hosts = [
    'https://h0.example',
    'https://h1.example',
    'https://h2.example',
    'https://h3.example',
  ];
  const event = fc.record({
    host: fc.integer({ min: 0, max: hosts.length - 1 }),
    ok: fc.boolean(),
    ms: fc.integer({ min: 0, max: 20_000 }),
    at: fc.integer({ min: 0, max: 3_600_000 }),
  });
  const urlsArb = fc.uniqueArray(fc.integer({ min: 0, max: hosts.length - 1 }), {
    minLength: 1,
    maxLength: hosts.length,
  });
  const apply = (events: { host: number; ok: boolean; ms: number; at: number }[]) => {
    const store = memoryStatsStore();
    for (const e of [...events].sort((a, b) => a.at - b.at)) {
      const k = hosts[e.host] as string;
      store.update(k, (p) => (e.ok ? recordSuccess(p, e.ms) : recordFailure(p, e.at)));
    }
    return store.snapshot();
  };

  it('never adds, drops or duplicates a source', () => {
    fc.assert(
      fc.property(
        fc.array(event),
        urlsArb,
        fc.integer({ min: 0, max: 7_200_000 }),
        (ev, idx, now) => {
          const urls = idx.map((i) => `${hosts[i]}/song`);
          const ranked = rankSources(urls, apply(ev), now);
          expect([...ranked].sort()).toEqual([...urls].sort());
        },
      ),
    );
  });

  it('never ranks a cooling-down host above one that is not', () => {
    fc.assert(
      fc.property(
        fc.array(event),
        urlsArb,
        fc.integer({ min: 0, max: 7_200_000 }),
        (ev, idx, now) => {
          const urls = idx.map((i) => `${hosts[i]}/song`);
          const stats = apply(ev);
          const cooling = rankSources(urls, stats, now).map((u) => inCooldown(stats[key(u)], now));
          // once a cooling host appears, every later one is cooling too
          const first = cooling.indexOf(true);
          if (first >= 0) expect(cooling.slice(first).every(Boolean)).toBe(true);
        },
      ),
    );
  });

  it('is deterministic for the same history and time', () => {
    fc.assert(
      fc.property(
        fc.array(event),
        urlsArb,
        fc.integer({ min: 0, max: 7_200_000 }),
        (ev, idx, now) => {
          const urls = idx.map((i) => `${hosts[i]}/song`);
          expect(rankSources(urls, apply(ev), now)).toEqual(rankSources(urls, apply(ev), now));
        },
      ),
    );
  });
});
