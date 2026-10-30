import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { buildPayload, type PresencePayload } from './presence';
import { canEvictMailbox, complementarity, planReplication, targetReplicas } from './replica';

const now = 10_000_000;
const donor = (id: string, over: Partial<PresencePayload> = {}): PresencePayload => ({
  ...buildPayload(
    { deviceId: id, userId: `user-${id}`, holds: [], freeDonatedBytes: 100, onlineHoursMask: 0 },
    {
      online: true,
      tabVisible: true,
      audioPlaying: false,
      seedingEnabled: true,
      saveData: false,
      underBandwidthCap: true,
    },
    now,
  ),
  ...over,
});

describe('replica controller policy', () => {
  it('target replicas grow with popularity within [3, 10]', () => {
    expect(targetReplicas(0, 1000)).toBe(3);
    expect(targetReplicas(1000, 1000)).toBe(10);
    expect(targetReplicas(5, 0)).toBe(3);
    fc.assert(
      fc.property(fc.nat(1e6), fc.nat(1e6), (p, m) => {
        const t = targetReplicas(p, Math.max(p, m));
        return t >= 3 && t <= 10;
      }),
    );
  });

  it('assigns under-replicated tracks to donors with space, not owner nor existing holders', () => {
    const tracks = [{ infohash: 'a', sizeBytes: 10, playCount: 0, uploaderId: 'user-d1' }];
    const entries = [
      donor('d1'),
      donor('d2'),
      donor('d3', { holds: ['a'] }),
      donor('d4', { freeDonatedBytes: 5 }),
    ];
    const plan = planReplication(tracks, entries, now);
    const ids = plan.map((p) => p.deviceId).sort();
    expect(ids).toEqual(['d2']); // d1 is owner, d3 already holds, d4 lacks space
  });

  it('prefers donors online at different hours than the owner', () => {
    const ownerMask = 0b000000000000111111111111; // hours 0-11
    const night = 0b111111111111000000000000; // hours 12-23 (complementary)
    const same = 0b000000000000111111111111;
    const tracks = [{ infohash: 'a', sizeBytes: 10, playCount: 0, ownerHoursMask: ownerMask }];
    const entries = [
      donor('same', { onlineHoursMask: same }),
      donor('night', { onlineHoursMask: night }),
    ];
    // 2 donors, deficit 3: both get it; to test ordering use a limit of one via maxPerDonor
    const plan = planReplication(tracks, entries, now, {
      minTarget: 1,
      maxTarget: 1,
      maxPerDonor: 1,
      mailboxMinReplicas: 3,
      mailboxMinAgeMs: 0,
    });
    expect(plan.map((p) => p.deviceId)).toEqual(['night']);
    expect(complementarity(night, ownerMask)).toBe(1);
    expect(complementarity(same, ownerMask)).toBe(0);
  });

  it('never exceeds per-donor limits or free space', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: 50 }), { minLength: 1, maxLength: 20 }),
        (sizes) => {
          const tracks = sizes.map((s, i) => ({ infohash: `t${i}`, sizeBytes: s, playCount: i }));
          const entries = [
            donor('x', { freeDonatedBytes: 60 }),
            donor('y', { freeDonatedBytes: 30 }),
          ];
          const plan = planReplication(tracks, entries, now);
          for (const e of entries) {
            const mine = plan.filter((p) => p.deviceId === e.deviceId);
            const bytes = mine.reduce(
              (n, p) => n + (tracks.find((t) => t.infohash === p.infohash)?.sizeBytes ?? 0),
              0,
            );
            if (mine.length > 3 || bytes > e.freeDonatedBytes) return false;
          }
          return true;
        },
      ),
    );
  });

  it('offline donors get nothing', () => {
    const stale = donor('old', { heartbeatAt: now - 200_000 });
    expect(planReplication([{ infohash: 'a', sizeBytes: 1, playCount: 0 }], [stale], now)).toEqual(
      [],
    );
  });

  it('mailbox eviction needs enough real replicas AND age', () => {
    const day = 86_400_000;
    expect(canEvictMailbox({ healthyReplicas: 3, ageMs: 8 * day })).toBe(true);
    expect(canEvictMailbox({ healthyReplicas: 2, ageMs: 30 * day })).toBe(false);
    expect(canEvictMailbox({ healthyReplicas: 9, ageMs: 1 * day })).toBe(false);
  });
});
