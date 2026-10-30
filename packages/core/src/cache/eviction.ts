import type { LocalTrack, Pool } from '../types';
import { DEFAULT_SCORE_CONFIG, evictionScore, lruScore, type ScoreConfig } from './scoring';

export type EvictionPolicy = 'lru' | 'scored';

export interface EvictionRequest {
  tracks: readonly LocalTrack[];
  /** infohashes that must not be evicted (currently playing / queued next). */
  protectedHashes: ReadonlySet<string>;
  /** Pools that may be evicted from, e.g. ['donated'] for a donation request. */
  evictablePools: readonly Pool[];
  /** Evict until at least this many bytes are freed. */
  bytesNeeded: number;
  policy: EvictionPolicy;
  now: number;
  config?: ScoreConfig;
}

/**
 * Pure eviction choice. Returns infohashes in the order they should be evicted.
 * Never selects pinned tracks (even if 'pinned' is passed by mistake) or protected tracks.
 * Returns as many as are available; the caller checks whether `bytesNeeded` was reached.
 *
 * Incomplete downloads are the cheapest to throw away, so they sort before complete ones.
 */
export function chooseEvictions(req: EvictionRequest): string[] {
  if (req.bytesNeeded <= 0) return [];
  const cfg = req.config ?? DEFAULT_SCORE_CONFIG;
  const candidates = req.tracks.filter(
    (t) =>
      t.pool !== 'pinned' &&
      req.evictablePools.includes(t.pool) &&
      !req.protectedHashes.has(t.infohash),
  );
  const maxPlay = req.tracks.reduce((m, t) => Math.max(m, t.playCount), 0);
  const key = (t: LocalTrack) =>
    req.policy === 'lru' ? lruScore(t) : evictionScore(t, req.now, maxPlay, cfg);

  // Donated tracks go before hot ones when both are allowed: the user's own listening wins.
  const poolRank = (p: Pool) => (p === 'donated' ? 0 : 1);
  const sorted = [...candidates].sort(
    (a, b) =>
      Number(a.complete) - Number(b.complete) ||
      poolRank(a.pool) - poolRank(b.pool) ||
      key(a) - key(b) ||
      a.infohash.localeCompare(b.infohash),
  );

  const out: string[] = [];
  let freed = 0;
  for (const t of sorted) {
    if (freed >= req.bytesNeeded) break;
    out.push(t.infohash);
    freed += t.sizeBytes;
  }
  return out;
}
