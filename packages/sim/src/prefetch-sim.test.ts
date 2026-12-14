import { describe, expect, it } from 'vitest';
import {
  PREFETCH_STRATEGIES,
  predictivePrefetchConfig,
  prefetchTable,
  runPrefetchSim,
} from './prefetch-sim';

const cfg = predictivePrefetchConfig({ seed: 3, listeners: 8, days: 20 });
const byName = (n: string) => {
  const s = PREFETCH_STRATEGIES.find((x) => x.name.startsWith(n));
  if (!s) throw new Error(`no strategy ${n}`);
  return runPrefetchSim(cfg, s);
};

describe('predictive-prefetch simulation', () => {
  it('is reproducible from its seed', () => {
    const s = PREFETCH_STRATEGIES[3];
    if (!s) throw new Error('missing strategy');
    expect(runPrefetchSim(cfg, s)).toEqual(runPrefetchSim(cfg, s));
  });

  it('plays the same songs under every strategy (they are compared on equal terms)', () => {
    const plays = PREFETCH_STRATEGIES.map((s) => runPrefetchSim(cfg, s).plays);
    expect(new Set(plays).size).toBe(1);
  });

  it('warming up the queue beats nothing, and guessing adds instant starts on top', () => {
    const none = byName('no warm-up');
    const queue = byName('queue only');
    const guess = byName('queue + guess, default');
    expect(none.wastedMbPer100).toBe(0);
    expect(queue.instantPct).toBeGreaterThan(none.instantPct);
    expect(guess.instantPct).toBeGreaterThan(queue.instantPct);
    expect(guess.guesses).toBeGreaterThan(0);
  });

  it('a stricter threshold guesses less and wastes less', () => {
    const loose = byName('queue + guess, loose');
    const strict = byName('queue + guess, strict');
    expect(strict.guesses).toBeLessThan(loose.guesses);
    expect(strict.wastedMbPer100).toBeLessThan(loose.wastedMbPer100);
  });

  it('prints one table row per strategy', () => {
    const md = prefetchTable(PREFETCH_STRATEGIES.map((s) => runPrefetchSim(cfg, s)));
    expect(md.split('\n')).toHaveLength(2 + PREFETCH_STRATEGIES.length);
  });
});
