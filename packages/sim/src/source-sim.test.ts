import { raceSources } from '@swarmplay/core';
import { describe, expect, it, vi } from 'vitest';
import { Rng } from './rng';
import {
  SOURCE_STRATEGIES,
  flakyMirrorsConfig,
  probeHost,
  runSourceSim,
  sequential,
  simulateRace,
  type ProbeResult,
} from './source-sim';

const fixed =
  (plan: Record<string, ProbeResult>) =>
  (url: string): ProbeResult =>
    plan[url] as ProbeResult;

describe('source simulator', () => {
  it('hedges: a slow leader is overtaken by the backup started after hedgeMs', () => {
    const r = simulateRace(
      ['a', 'b'],
      fixed({ a: { ok: true, ms: 2000 }, b: { ok: true, ms: 100 } }),
      300,
    );
    expect(r).toMatchObject({ winner: 'b', ms: 400, requests: 2 });
  });

  it('a fast failure starts the next source at once', () => {
    const r = simulateRace(
      ['a', 'b', 'c'],
      fixed({ a: { ok: false, ms: 50 }, b: { ok: false, ms: 50 }, c: { ok: true, ms: 100 } }),
      300,
    );
    expect(r).toMatchObject({ winner: 'c', ms: 200, requests: 3 });
    expect(r.outcomes.map((o) => o.url)).toEqual(['a', 'b', 'c']);
  });

  it('reports no winner, and when, if every source fails', () => {
    const r = simulateRace(
      ['a', 'b'],
      fixed({ a: { ok: false, ms: 4000 }, b: { ok: false, ms: 4000 } }),
      300,
    );
    expect(r).toMatchObject({ winner: null, ms: 4300 });
  });

  it('agrees with the real core raceSources on winner and time', async () => {
    vi.useFakeTimers();
    try {
      const rng = new Rng(3);
      for (let i = 0; i < 40; i++) {
        const plan: Record<string, ProbeResult> = {};
        for (const u of ['a', 'b', 'c'])
          plan[u] = { ok: rng.chance(0.6), ms: Math.round(rng.range(20, 1500)) };
        const sim = simulateRace(['a', 'b', 'c'], fixed(plan), 300);
        const t0 = Date.now();
        let done: string | null | undefined;
        void raceSources(
          ['a', 'b', 'c'],
          (url) =>
            new Promise((res) => setTimeout(() => res(plan[url] as ProbeResult), plan[url]?.ms)),
          { hedgeMs: 300 },
        ).then((w) => (done = w));
        while (done === undefined) await vi.advanceTimersByTimeAsync(1);
        expect(done).toBe(sim.winner);
        expect(Date.now() - t0).toBeGreaterThanOrEqual(sim.ms);
        expect(Date.now() - t0).toBeLessThanOrEqual(sim.ms + 2);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('sequential tries one source at a time, adding up the waits', () => {
    const r = sequential(
      ['a', 'b'],
      fixed({ a: { ok: false, ms: 4000 }, b: { ok: true, ms: 100 } }),
    );
    expect(r).toMatchObject({ winner: 'b', ms: 4100, requests: 2 });
  });

  it('a host that is down fails, either fast or at the timeout', () => {
    const h = {
      url: 'https://x',
      medianMs: 100,
      sigma: 0,
      failRate: 0,
      outages: [[10, 20]] as Array<[number, number]>,
      fastFailWhenDown: 0,
    };
    expect(probeHost(h, 15, 4000, new Rng(1))).toEqual({ ok: false, ms: 4000 });
    expect(probeHost(h, 25, 4000, new Rng(1))).toEqual({ ok: true, ms: 100 });
  });

  it('is deterministic, and ranking + hedging beats the fixed order on flaky mirrors', () => {
    const cfg = flakyMirrorsConfig({ seed: 1, hours: 24, devices: 10 });
    const [fixedOrder, , ranked] = SOURCE_STRATEGIES.map((s) => runSourceSim(cfg, s));
    expect(runSourceSim(cfg, SOURCE_STRATEGIES[2]!)).toEqual(ranked); // eslint-disable-line @typescript-eslint/no-non-null-assertion -- fixed list
    expect(ranked!.p95!).toBeLessThan(fixedOrder!.p95!); // eslint-disable-line @typescript-eslint/no-non-null-assertion -- both found sources
    expect(ranked!.failedPct).toBeLessThanOrEqual(fixedOrder!.failedPct); // eslint-disable-line @typescript-eslint/no-non-null-assertion -- see above
  });
});
