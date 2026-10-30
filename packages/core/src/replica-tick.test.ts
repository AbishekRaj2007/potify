import { describe, expect, it } from 'vitest';
import { buildPayload, type PresencePayload } from './presence';
import {
  SEEDER_DEVICE_PREFIX,
  runReplicaTick,
  type ReplicaTickStore,
  type TickTrack,
} from './replica-tick';

const now = 50 * 86_400_000;
const dev = (
  id: string,
  holds: string[],
  userId: string | null = `u-${id}`,
  free = 1_000_000,
): PresencePayload =>
  buildPayload(
    { deviceId: id, userId, holds, freeDonatedBytes: free, onlineHoursMask: 0 },
    {
      online: true,
      tabVisible: true,
      audioPlaying: false,
      seedingEnabled: true,
      saveData: false,
      underBandwidthCap: true,
    },
    now,
  );

function memStore(
  tracks: TickTrack[],
  requests = [] as Array<{
    trackId: string;
    infohash: string;
    requesterId: string;
    fulfilled: boolean;
  }>,
) {
  const log = {
    snapshots: [] as Array<{ trackId: string; seeders: number }>,
    assignments: [] as unknown[],
    fulfilled: [] as unknown[],
    evicted: [] as string[],
  };
  const store: ReplicaTickStore = {
    listActiveTracks: async () => tracks,
    listOpenRequests: async () => requests,
    writeSnapshots: async (r) => void log.snapshots.push(...r),
    writeAssignments: async (r) => void log.assignments.push(...r),
    markRequestsFulfilled: async (r) => void log.fulfilled.push(...r),
    evictMailbox: async (t) => void log.evicted.push(t.id),
  };
  return { store, log };
}
const track = (id: string, over: Partial<TickTrack> = {}): TickTrack => ({
  id,
  infohash: id.repeat(40).slice(0, 40),
  sizeBytes: 1000,
  playCount: 0,
  uploaderId: 'owner',
  hasMailbox: true,
  createdAtMs: 0,
  ...over,
});

describe('runReplicaTick', () => {
  it('snapshots peer replicas only (seeder excluded) and asks donors to fetch under-replicated tracks', async () => {
    const t = track('a');
    const { store, log } = memStore([t]);
    const presence = [
      dev('d1', [t.infohash]),
      dev('d2', []),
      dev('d3', []),
      dev(`${SEEDER_DEVICE_PREFIX}1`, [t.infohash], null),
    ];
    const r = await runReplicaTick(store, presence, now);
    expect(log.snapshots).toEqual([{ trackId: 'a', seeders: 1 }]);
    expect(r.assignments.map((a) => a.deviceId).sort()).toEqual(['d2', 'd3']); // target 3, has 1 => 2 more
  });

  it('does not message anonymous devices', async () => {
    const t = track('a');
    const { store } = memStore([t]);
    const r = await runReplicaTick(store, [dev('anon', [], null)], now);
    expect(r.assignments).toEqual([]);
  });

  it('evicts the mailbox copy only with enough replicas AND age; never for base-library tracks', async () => {
    const old = track('a', { createdAtMs: 0 });
    const young = track('b', { createdAtMs: now - 86_400_000 });
    const base = track('c', { uploaderId: null });
    const { store, log } = memStore([old, young, base]);
    const holds = [old, young, base].map((t) => t.infohash);
    const presence = [dev('d1', holds), dev('d2', holds), dev('d3', holds)];
    await runReplicaTick(store, presence, now);
    expect(log.evicted).toEqual(['a']);
  });

  it('marks requests fulfilled once a live holder (or a backup) exists', async () => {
    const t = track('a', { hasMailbox: false });
    const { store, log } = memStore(
      [t],
      [{ trackId: 'a', infohash: t.infohash, requesterId: 'me', fulfilled: false }],
    );
    await runReplicaTick(store, [dev('d1', [])], now);
    expect(log.fulfilled).toEqual([]);
    await runReplicaTick(store, [dev('d1', [t.infohash])], now);
    expect(log.fulfilled).toEqual([{ trackId: 'a', requesterId: 'me' }]);
  });
});
