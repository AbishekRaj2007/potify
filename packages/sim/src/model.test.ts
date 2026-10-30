import { describe, expect, it } from 'vitest';
import { runSim } from './model';
import { buildScenario } from './scenarios';

const opts = { nodes: 20, seed: 42, hours: 24 };

describe('swarm model', () => {
  it('is deterministic for a given seed', async () => {
    const a = await runSim(buildScenario('growing-swarm', opts));
    const b = await runSim(buildScenario('growing-swarm', opts));
    expect(a).toEqual(b);
  });

  it('cold start (1 user) works from the web seed alone, with no peers', async () => {
    const r = await runSim(buildScenario('cold-start', { ...opts, nodes: 1, hours: 4 }));
    expect(r.failedPlays).toBe(0);
    expect(r.bytes.peers).toBe(0);
    expect(r.bytes.webseed + r.bytes.cache).toBeGreaterThan(0);
    expect(r.availabilityPct).toBe(100);
  });

  it('peers take over a meaningful share of bytes as the swarm grows (cheaper with more users)', async () => {
    const small = await runSim(buildScenario('growing-swarm', { ...opts, nodes: 3 }));
    const big = await runSim(buildScenario('growing-swarm', { ...opts, nodes: 20 }));
    expect(big.peerOffloadPct ?? 0).toBeGreaterThan(small.peerOffloadPct ?? 0);
    expect(big.peerOffloadPct ?? 0).toBeGreaterThan(20);
  });

  it('Phase 7 AC: after the uploader leaves, tracks whose replica target was met stay >= 99% available', async () => {
    const r = await runSim(buildScenario('uploader-leaves', { ...opts, nodes: 30, hours: 48 }));
    expect(r.controllerAssignments).toBeGreaterThan(0);
    expect(r.availabilityTargetMetPct).not.toBeNull();
    expect(r.availabilityTargetMetPct as number).toBeGreaterThanOrEqual(99);
  });

  it('without the replica controller the same scenario is clearly worse (the controller matters)', async () => {
    const withC = await runSim(buildScenario('uploader-leaves', { ...opts, nodes: 30, hours: 48 }));
    const without = await runSim({
      ...buildScenario('uploader-leaves', { ...opts, nodes: 30, hours: 48 }),
      controller: false,
    });
    expect(withC.availabilityPct).toBeGreaterThan(without.availabilityPct);
  });

  it('cache pressure: CacheManager never exceeds the cap under heavy churn of tracks', async () => {
    const r = await runSim(buildScenario('cache-pressure', { ...opts, nodes: 10, hours: 12 }));
    expect(r.maxCacheUsageRatio).toBeLessThanOrEqual(1);
    expect(r.plays).toBeGreaterThan(100);
  });

  it('popular burst is served mostly by peers once the first listeners have it', async () => {
    const r = await runSim(buildScenario('popular-burst', { ...opts, nodes: 20, hours: 6 }));
    expect(r.peerOffloadPct ?? 0).toBeGreaterThan(10);
    expect(r.failedPlays).toBe(0);
  });
});
