import { effectiveState, isReplica, replicaCounts, type PresencePayload } from './presence';

/** Replica-controller policy (Phase 7). Pure: the scheduled worker reads presence and calls this. */

export interface ReplicaPolicy {
  minTarget: number;
  maxTarget: number;
  /** Max "please fetch" requests handed to one donor per tick. */
  maxPerDonor: number;
  /** Mailbox (R2) copy may only be dropped with at least this many healthy replicas... */
  mailboxMinReplicas: number;
  /** ...and when older than this. */
  mailboxMinAgeMs: number;
}

export const DEFAULT_REPLICA_POLICY: ReplicaPolicy = {
  minTarget: 3,
  maxTarget: 10,
  maxPerDonor: 3,
  mailboxMinReplicas: 3,
  mailboxMinAgeMs: 7 * 24 * 60 * 60 * 1000,
};

/** Popularity-weighted target replica count in [minTarget, maxTarget]. */
export function targetReplicas(
  playCount: number,
  maxPlayCount: number,
  p: ReplicaPolicy = DEFAULT_REPLICA_POLICY,
): number {
  const pop = maxPlayCount > 0 ? Math.log1p(Math.max(0, playCount)) / Math.log1p(maxPlayCount) : 0;
  return Math.round(p.minTarget + (p.maxTarget - p.minTarget) * Math.min(1, pop));
}

export interface ReplicaTrackInfo {
  infohash: string;
  sizeBytes: number;
  playCount: number;
  uploaderId?: string | null;
  /** Hours (UTC) the owner is typically online, as a 24-bit mask. Optional. */
  ownerHoursMask?: number;
}

export interface Assignment {
  deviceId: string;
  infohash: string;
}

const popcount = (n: number): number => {
  let c = 0;
  for (let x = n >>> 0; x; x &= x - 1) c++;
  return c;
};

/** Higher = donor is online at different hours from the owner (so the pair covers more of the day). */
export function complementarity(donorMask: number, ownerMask: number | undefined): number {
  if (ownerMask === undefined || ownerMask === 0) return 0.5; // unknown: neutral
  const donorOnly = popcount(donorMask & ~ownerMask & 0xffffff);
  const donorTotal = Math.max(1, popcount(donorMask & 0xffffff));
  return donorOnly / donorTotal;
}

/**
 * For each under-replicated track, pick online donors that have free donated space and don't
 * already hold it. Most under-replicated first; prefer complementary online hours, then more free space.
 */
export function planReplication(
  tracks: readonly ReplicaTrackInfo[],
  entries: readonly PresencePayload[],
  now: number,
  policy: ReplicaPolicy = DEFAULT_REPLICA_POLICY,
): Assignment[] {
  const counts = replicaCounts(entries, now);
  const maxPlay = tracks.reduce((m, t) => Math.max(m, t.playCount), 0);
  const donors = entries.filter((e) => isReplica(e, now) && e.freeDonatedBytes > 0);
  const budget = new Map(
    donors.map((d) => [d.deviceId, { free: d.freeDonatedBytes, assigned: 0 }]),
  );

  const deficits = tracks
    .map((t) => ({
      t,
      deficit: targetReplicas(t.playCount, maxPlay, policy) - (counts.get(t.infohash) ?? 0),
    }))
    .filter((x) => x.deficit > 0)
    .sort(
      (a, b) =>
        b.deficit - a.deficit ||
        b.t.playCount - a.t.playCount ||
        a.t.infohash.localeCompare(b.t.infohash),
    );

  const out: Assignment[] = [];
  for (const { t, deficit } of deficits) {
    const candidates = donors
      .filter((d) => {
        const b = budget.get(d.deviceId);
        return (
          b !== undefined &&
          b.assigned < policy.maxPerDonor &&
          b.free >= t.sizeBytes &&
          !d.holds.includes(t.infohash) &&
          (t.uploaderId == null || d.userId !== t.uploaderId)
        );
      })
      .sort(
        (a, b) =>
          complementarity(b.onlineHoursMask, t.ownerHoursMask) -
            complementarity(a.onlineHoursMask, t.ownerHoursMask) ||
          b.freeDonatedBytes - a.freeDonatedBytes ||
          a.deviceId.localeCompare(b.deviceId),
      );
    for (const d of candidates.slice(0, deficit)) {
      const b = budget.get(d.deviceId);
      if (!b) continue;
      b.assigned += 1;
      b.free -= t.sizeBytes;
      out.push({ deviceId: d.deviceId, infohash: t.infohash });
    }
  }
  return out;
}

/** Mailbox eviction: drop the R2 copy only when enough REAL replicas exist and the copy is old enough. */
export function canEvictMailbox(
  input: { healthyReplicas: number; ageMs: number },
  policy: ReplicaPolicy = DEFAULT_REPLICA_POLICY,
): boolean {
  return (
    input.healthyReplicas >= policy.mailboxMinReplicas && input.ageMs >= policy.mailboxMinAgeMs
  );
}

/** Live (non-offline) devices: used by the snapshot job. */
export const onlineDevices = (
  entries: readonly PresencePayload[],
  now: number,
): PresencePayload[] => entries.filter((e) => effectiveState(e, now) !== 'offline');
