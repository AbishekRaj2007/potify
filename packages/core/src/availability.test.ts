import { describe, expect, it } from 'vitest';
import { availabilityOf, fulfillableRequests } from './availability';

describe('availability badge', () => {
  it('shows peers only when the network is big enough', () => {
    expect(availabilityOf({ replicas: 3, backedUp: true, networkSize: 20 }).label).toBe(
      'Available (3 peers)',
    );
    expect(availabilityOf({ replicas: 1, backedUp: true, networkSize: 2 }).label).toBe('Available');
    expect(availabilityOf({ replicas: 1, backedUp: false, networkSize: 20 }).label).toBe(
      'Available (1 peer)',
    );
  });
  it('falls back to Backed up, then Owner offline', () => {
    expect(availabilityOf({ replicas: 0, backedUp: true, networkSize: 20 }).kind).toBe('backed-up');
    expect(availabilityOf({ replicas: 0, backedUp: false, networkSize: 20 })).toMatchObject({
      kind: 'owner-offline',
      canRequest: true,
    });
  });
  it('finds requests that a live holder can now satisfy', () => {
    const reqs = [
      { trackId: '1', infohash: 'a', requesterId: 'u', fulfilled: false },
      { trackId: '2', infohash: 'b', requesterId: 'u', fulfilled: false },
      { trackId: '3', infohash: 'c', requesterId: 'u', fulfilled: true },
    ];
    expect(
      fulfillableRequests(
        reqs,
        new Map([
          ['a', 1],
          ['c', 5],
        ]),
      ).map((r) => r.trackId),
    ).toEqual(['1']);
  });
});
