import { fulfillableRequests, type TrackRequest } from './availability';
import { isReplica, replicaCounts, type PresencePayload } from './presence';
import {
  DEFAULT_REPLICA_POLICY,
  canEvictMailbox,
  planReplication,
  type ReplicaPolicy,
} from './replica';

/** Device ids published by the always-on seeder start with this; it is a backup, not a "peer replica". */
export const SEEDER_DEVICE_PREFIX = 'seeder:';

export interface TickTrack {
  id: string;
  infohash: string;
  sizeBytes: number;
  playCount: number;
  uploaderId: string | null;
  /** A mailbox (R2) copy currently backs this track. */
  hasMailbox: boolean;
  createdAtMs: number;
}

/** Storage edge for the replica controller. In-memory in the simulator/tests (the app has no backend to run it against). */
export interface ReplicaTickStore {
  listActiveTracks(): Promise<TickTrack[]>;
  listOpenRequests(): Promise<Array<TrackRequest>>;
  writeSnapshots(rows: Array<{ trackId: string; seeders: number }>): Promise<void>;
  /** Must skip assignments already open for the same (deviceId, infohash). */
  writeAssignments(
    rows: Array<{ userId: string; deviceId: string; infohash: string }>,
  ): Promise<void>;
  markRequestsFulfilled(
    requestKeys: Array<{ trackId: string; requesterId: string }>,
  ): Promise<void>;
  evictMailbox(track: TickTrack): Promise<void>;
}

export interface ReplicaTickResult {
  snapshots: number;
  assignments: Array<{ deviceId: string; infohash: string }>;
  fulfilledRequests: number;
  mailboxEvicted: string[];
}

/**
 * One pass of the replica controller (Phase 7):
 *  1. count live peer replicas per track from presence -> seeder_snapshots
 *  2. under-replicated tracks -> "please fetch X" assignments for donors with free donated space
 *  3. requests whose track now has a holder -> fulfilled (client notifies on next login)
 *  4. mailbox copies dropped only when enough REAL replicas exist and the copy is old enough
 */
export async function runReplicaTick(
  store: ReplicaTickStore,
  presence: readonly PresencePayload[],
  now: number,
  policy: ReplicaPolicy = DEFAULT_REPLICA_POLICY,
): Promise<ReplicaTickResult> {
  const peers = presence.filter((e) => !e.deviceId.startsWith(SEEDER_DEVICE_PREFIX));
  const tracks = await store.listActiveTracks();
  const counts = replicaCounts(peers, now);

  await store.writeSnapshots(
    tracks.map((t) => ({ trackId: t.id, seeders: counts.get(t.infohash) ?? 0 })),
  );

  const plan = planReplication(
    tracks.map((t) => ({
      infohash: t.infohash,
      sizeBytes: t.sizeBytes,
      playCount: t.playCount,
      uploaderId: t.uploaderId,
    })),
    peers,
    now,
    policy,
  );
  const byDevice = new Map(peers.filter((e) => isReplica(e, now)).map((e) => [e.deviceId, e]));
  const assignable = plan.flatMap((a) => {
    const userId = byDevice.get(a.deviceId)?.userId;
    return userId ? [{ userId, deviceId: a.deviceId, infohash: a.infohash }] : []; // anonymous devices can't receive durable messages
  });
  if (assignable.length) await store.writeAssignments(assignable);

  const backedUp = new Set(
    tracks
      .filter(
        (t) =>
          t.hasMailbox ||
          presence.some(
            (e) =>
              e.deviceId.startsWith(SEEDER_DEVICE_PREFIX) &&
              isReplica(e, now) &&
              e.holds.includes(t.infohash),
          ),
      )
      .map((t) => t.infohash),
  );
  const fulfilled = fulfillableRequests(await store.listOpenRequests(), counts, backedUp);
  if (fulfilled.length)
    await store.markRequestsFulfilled(
      fulfilled.map((r) => ({ trackId: r.trackId, requesterId: r.requesterId })),
    );

  const mailboxEvicted: string[] = [];
  for (const t of tracks) {
    if (!t.hasMailbox || t.uploaderId === null) continue; // base-library tracks are never mailbox-evicted
    if (
      canEvictMailbox(
        { healthyReplicas: counts.get(t.infohash) ?? 0, ageMs: now - t.createdAtMs },
        policy,
      )
    ) {
      await store.evictMailbox(t);
      mailboxEvicted.push(t.id);
    }
  }
  return {
    snapshots: tracks.length,
    assignments: assignable.map(({ deviceId, infohash }) => ({ deviceId, infohash })),
    fulfilledRequests: fulfilled.length,
    mailboxEvicted,
  };
}
