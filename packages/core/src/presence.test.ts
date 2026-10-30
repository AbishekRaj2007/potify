import { describe, expect, it } from 'vitest';
import {
  buildPayload,
  canServe,
  computePresenceState,
  isReplica,
  networkSize,
  replicaCounts,
  type PresenceInputs,
} from './presence';

const base: PresenceInputs = {
  online: true,
  tabVisible: true,
  audioPlaying: false,
  seedingEnabled: true,
  saveData: false,
  underBandwidthCap: true,
};
const pay = (over: Partial<PresenceInputs>, holds: string[], at: number, id = 'd') =>
  buildPayload(
    { deviceId: id, userId: 'u', holds, freeDonatedBytes: 0, onlineHoursMask: 0 },
    { ...base, ...over },
    at,
  );

describe('presence state machine', () => {
  it('maps inputs to states', () => {
    expect(computePresenceState({ ...base, online: false })).toBe('offline');
    expect(computePresenceState({ ...base, audioPlaying: true })).toBe('playing');
    expect(computePresenceState(base)).toBe('seeding');
    expect(computePresenceState({ ...base, tabVisible: false })).toBe('idle'); // backgrounded tab
    expect(computePresenceState({ ...base, seedingEnabled: false })).toBe('idle');
    expect(computePresenceState({ ...base, saveData: true })).toBe('idle');
    expect(computePresenceState({ ...base, underBandwidthCap: false })).toBe('idle');
  });

  it('a hidden tab that is playing audio may still serve', () => {
    expect(canServe({ ...base, tabVisible: false, audioPlaying: true })).toBe(true);
  });

  it('replica = seeding|playing + fresh heartbeat + allowed to serve', () => {
    const now = 1_000_000;
    const p = pay({}, ['h'], now);
    expect(isReplica(p, now + 89_000)).toBe(true);
    expect(isReplica(p, now + 90_000)).toBe(false); // offline after 90 s without heartbeat
    expect(isReplica(pay({ tabVisible: false }, ['h'], now), now)).toBe(false); // idle
    expect(isReplica(pay({ audioPlaying: true, seedingEnabled: false }, ['h'], now), now)).toBe(
      false,
    ); // playing but not serving
  });

  it('counts replicas per infohash; two devices of one account count twice', () => {
    const now = 5_000_000;
    const entries = [
      pay({}, ['a', 'b'], now, 'd1'),
      pay({ audioPlaying: true }, ['a'], now, 'd2'),
      pay({ tabVisible: false }, ['a'], now, 'd3'),
    ];
    const c = replicaCounts(entries, now);
    expect(c.get('a')).toBe(2);
    expect(c.get('b')).toBe(1);
    expect(networkSize(entries, now)).toBe(3);
  });
});
