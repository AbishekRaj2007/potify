import { describe, expect, it } from 'vitest';
import {
  LOCALITY_STRATEGIES,
  localityTable,
  peerLocalityConfig,
  runLocalitySim,
} from './locality-sim';

const cfg = peerLocalityConfig({ seed: 7, downloads: 120 });
const [before, , after] = LOCALITY_STRATEGIES.map((s) => runLocalitySim(cfg, s));

describe('peer-locality simulation', () => {
  it('is reproducible from its seed', () => {
    const current = LOCALITY_STRATEGIES[2];
    if (!current) throw new Error('three strategies expected');
    expect(runLocalitySim(cfg, current)).toEqual(after);
  });

  it('without the policy nothing is let go', () => {
    expect(before?.dropsPerDownload).toBe(0);
  });

  it('the policy moves bytes off the relay without slowing songs down', () => {
    if (!before || !after) throw new Error('two strategies expected');
    expect(after.relayKbPerDownload).toBeLessThan(before.relayKbPerDownload);
    expect(after.finishedPct).toBeGreaterThanOrEqual(before.finishedPct);
    expect(after.doneP50 ?? Infinity).toBeLessThanOrEqual((before.doneP50 ?? Infinity) + 1);
  });

  it('shares add up to 100%', () => {
    for (const r of [before, after])
      expect((r?.lanPct ?? 0) + (r?.directPct ?? 0) + (r?.relayPct ?? 0)).toBeCloseTo(100, 0);
  });

  it('with the playback guard, a small swarm stalls no more than without the policy', () => {
    const small = peerLocalityConfig({
      seed: 3,
      downloads: 200,
      peers: 4,
      overrides: { songBytes: 30 * 1048576 },
    });
    const [none, , guarded] = LOCALITY_STRATEGIES.map((s) => runLocalitySim(small, s));
    expect(guarded?.stalledPct ?? 100).toBeLessThanOrEqual((none?.stalledPct ?? 0) + 0.5);
    expect(guarded?.relayKbPerDownload ?? Infinity).toBeLessThanOrEqual(
      none?.relayKbPerDownload ?? 0,
    );
  });

  it('renders a markdown table', () => {
    if (!before || !after) throw new Error('two strategies expected');
    expect(localityTable([before, after]).split('\n')).toHaveLength(4);
  });

  it('peers the tracker offers again soon are let go again; the relay saving holds', () => {
    const [none, , policy] = LOCALITY_STRATEGIES;
    if (!none || !policy) throw new Error('strategies expected');
    // A long song, so dropped peers have time to come back before it is done.
    const big = peerLocalityConfig({
      seed: 7,
      downloads: 60,
      overrides: { songBytes: 30 * 1024 * 1024 },
    });
    const never = runLocalitySim({ ...big, reofferS: 0 }, policy);
    const fast = runLocalitySim({ ...big, reofferS: 5 }, policy);
    const usual = runLocalitySim(big, policy); // 60 s: most songs are done by then
    expect(fast.dropsPerDownload).toBeGreaterThan(never.dropsPerDownload);
    expect(fast.relayKbPerDownload).toBeLessThan(runLocalitySim(big, none).relayKbPerDownload);
    expect(Math.abs(usual.relayKbPerDownload - never.relayKbPerDownload)).toBeLessThan(20);
  });
});
