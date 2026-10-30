import { HEARTBEAT_INTERVAL_MS, OFFLINE_AFTER_MS, type PresenceState } from './types';

/** Inputs sampled from the browser (Visibility API, audio events, settings, Network Information). */
export interface PresenceInputs {
  online: boolean;
  tabVisible: boolean;
  audioPlaying: boolean;
  /** "Help the network" setting. */
  seedingEnabled: boolean;
  /** navigator.connection.saveData (best effort; undefined => false). */
  saveData: boolean;
  /** Monthly cap and rate cap not exceeded. */
  underBandwidthCap: boolean;
}

/**
 * plan.md section 6: seed only when ALL hold: enabled, tab visible or audio playing,
 * under the upload cap, and not saveData.
 */
export function canServe(i: PresenceInputs): boolean {
  return (
    i.online &&
    i.seedingEnabled &&
    !i.saveData &&
    i.underBandwidthCap &&
    (i.tabVisible || i.audioPlaying)
  );
}

/** The presence state machine (pure). offline -> playing -> seeding -> idle, by priority. */
export function computePresenceState(i: PresenceInputs): PresenceState {
  if (!i.online) return 'offline';
  if (i.audioPlaying) return 'playing';
  if (canServe(i)) return 'seeding';
  return 'idle';
}

/** What a device publishes to the Realtime Presence channel. Contains no personal data beyond the anonymous user id. */
export interface PresencePayload {
  /** Random per-tab id (a user can have several devices/tabs). */
  deviceId: string;
  userId: string | null;
  state: PresenceState;
  /** Whether this device may serve chunks right now (see canServe). */
  canServe: boolean;
  /** infohashes of COMPLETE tracks held locally. */
  holds: string[];
  /** Free bytes in the donated pool, for the replica controller. */
  freeDonatedBytes: number;
  /** 24-bit mask of UTC hours in which this device is usually online (replica controller input). */
  onlineHoursMask: number;
  heartbeatAt: number;
}

export function buildPayload(
  base: Pick<
    PresencePayload,
    'deviceId' | 'userId' | 'holds' | 'freeDonatedBytes' | 'onlineHoursMask'
  >,
  inputs: PresenceInputs,
  now: number,
): PresencePayload {
  return {
    ...base,
    state: computePresenceState(inputs),
    canServe: canServe(inputs),
    heartbeatAt: now,
  };
}

/** Offline after 90 s without a heartbeat. */
export const isFresh = (p: Pick<PresencePayload, 'heartbeatAt'>, now: number): boolean =>
  now - p.heartbeatAt < OFFLINE_AFTER_MS;

/** Effective state seen by other clients: a stale heartbeat means `offline`, whatever it last said. */
export function effectiveState(p: PresencePayload, now: number): PresenceState {
  return isFresh(p, now) ? p.state : 'offline';
}

/**
 * A replica is a device in state seeding|playing with a fresh heartbeat that is actually allowed
 * to serve. NOT merely an installed app (CLAUDE.md).
 */
export function isReplica(p: PresencePayload, now: number): boolean {
  const s = effectiveState(p, now);
  return (s === 'seeding' || s === 'playing') && p.canServe;
}

/** infohash -> number of live replicas holding it. Same-account devices each count (Phase 4). */
export function replicaCounts(
  entries: readonly PresencePayload[],
  now: number,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const e of entries) {
    if (!isReplica(e, now)) continue;
    for (const h of new Set(e.holds)) counts.set(h, (counts.get(h) ?? 0) + 1);
  }
  return counts;
}

/** Number of devices that are online at all (any non-offline state): "how big is the network?" */
export function networkSize(entries: readonly PresencePayload[], now: number): number {
  return entries.filter((e) => effectiveState(e, now) !== 'offline').length;
}

export { HEARTBEAT_INTERVAL_MS, OFFLINE_AFTER_MS };
