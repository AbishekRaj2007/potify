/** Per-track availability badge (Phase 6). Honest: it only counts real replicas. */

/** Below this many online devices we don't show a peer count: "0 peers" on a tiny network is noise. */
export const MIN_NETWORK_FOR_PEER_COUNT = 5;

export type Availability =
  | { kind: 'available'; peers: number; showCount: boolean; label: string }
  | { kind: 'backed-up'; label: string }
  | { kind: 'owner-offline'; label: string; canRequest: true };

export interface AvailabilityInput {
  /** Live replicas for this track (see replicaCounts). */
  replicas: number;
  /** A web seed / seeder copy exists. */
  backedUp: boolean;
  /** Devices online in the whole network. */
  networkSize: number;
}

export function availabilityOf(i: AvailabilityInput): Availability {
  if (i.replicas > 0) {
    const showCount = i.networkSize >= MIN_NETWORK_FOR_PEER_COUNT;
    return {
      kind: 'available',
      peers: i.replicas,
      showCount,
      label: showCount
        ? `Available (${i.replicas} ${i.replicas === 1 ? 'peer' : 'peers'})`
        : 'Available',
    };
  }
  if (i.backedUp) return { kind: 'backed-up', label: 'Backed up' };
  return { kind: 'owner-offline', label: 'Owner offline, request', canRequest: true };
}

export interface TrackRequest {
  trackId: string;
  infohash: string;
  requesterId: string;
  fulfilled: boolean;
}

/** Requests whose track now has a live holder: the requester is notified on next login and auto-fetches. */
export function fulfillableRequests(
  requests: readonly TrackRequest[],
  counts: ReadonlyMap<string, number>,
  backedUpInfohashes: ReadonlySet<string> = new Set(),
): TrackRequest[] {
  return requests.filter(
    (r) =>
      !r.fulfilled && ((counts.get(r.infohash) ?? 0) > 0 || backedUpInfohashes.has(r.infohash)),
  );
}
