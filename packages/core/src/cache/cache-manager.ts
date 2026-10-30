import { INCOMPLETE_PURGE_MS, type LocalTrack, type Pool } from '../types';
import { err, ok, type Result } from '../result';
import { chooseEvictions, type EvictionPolicy } from './eviction';
import type { ScoreConfig } from './scoring';

/**
 * Storage edge. In the browser this is IndexedDB (index) + OPFS (bytes); in tests it is in-memory.
 * `remove` must delete BOTH the index row and the bytes (evict at track granularity).
 */
export interface CacheStorage {
  loadIndex(): Promise<LocalTrack[]>;
  save(track: LocalTrack): Promise<void>;
  remove(infohash: string): Promise<void>;
}

export class MemoryCacheStorage implements CacheStorage {
  readonly rows = new Map<string, LocalTrack>();
  async loadIndex() {
    return [...this.rows.values()].map((r) => ({ ...r }));
  }
  async save(track: LocalTrack) {
    this.rows.set(track.infohash, { ...track });
  }
  async remove(infohash: string) {
    this.rows.delete(infohash);
  }
}

export type CacheError =
  | 'does-not-fit' // everything evictable is gone and it still doesn't fit: stream without caching
  | 'donation-budget' // donated pool is full
  | 'pinned-exceeds-cap' // pinning/lowering cap would break "pinned is never evicted"
  | 'not-found';

export interface CacheManagerOptions {
  storage: CacheStorage;
  /** Effective total cap in bytes (see effectiveCap()). */
  capBytes: number;
  /** Budget for the `donated` pool, a sub-budget of capBytes. */
  donatedCapBytes?: number;
  policy?: EvictionPolicy;
  scoreConfig?: ScoreConfig;
  now?: () => number;
}

export interface ReserveOk {
  evicted: string[];
}

/**
 * The only writer of cached audio (CLAUDE.md rule 4).
 *
 * Invariants (property-tested):
 *  - usage <= cap after every operation, where usage counts reserved bytes of incomplete downloads too
 *  - pinned tracks are never evicted
 *  - protected (playing/next) tracks are never evicted
 *  - donated usage <= donated budget
 *
 * Pinned is allowed to be at most `cap`; operations that would break that (pin too much, lower
 * the cap below pinned+protected) are refused instead of silently violating an invariant.
 * Every public mutation is serialized through a queue so concurrent calls can't interleave
 * between "check" and "write".
 */
export class CacheManager {
  private tracks = new Map<string, LocalTrack>();
  private protectedHashes = new Set<string>();
  private cap: number;
  private donatedCap: number;
  private policy: EvictionPolicy;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly storage: CacheStorage;
  private readonly now: () => number;
  private readonly scoreConfig?: ScoreConfig;

  constructor(opts: CacheManagerOptions) {
    this.storage = opts.storage;
    this.cap = Math.max(0, opts.capBytes);
    this.donatedCap = Math.min(this.cap, Math.max(0, opts.donatedCapBytes ?? 0));
    this.policy = opts.policy ?? 'scored';
    this.scoreConfig = opts.scoreConfig;
    this.now = opts.now ?? Date.now;
  }

  // ---- reads (synchronous snapshots) ----
  get capBytes() {
    return this.cap;
  }
  get donatedBudgetBytes() {
    return this.donatedCap;
  }
  get usageBytes() {
    let n = 0;
    for (const t of this.tracks.values()) n += t.sizeBytes;
    return n;
  }
  poolUsage(pool: Pool): number {
    let n = 0;
    for (const t of this.tracks.values()) if (t.pool === pool) n += t.sizeBytes;
    return n;
  }
  get(infohash: string): LocalTrack | undefined {
    const t = this.tracks.get(infohash);
    return t ? { ...t } : undefined;
  }
  /** True only for complete tracks: partial downloads can't be played from cache. */
  has(infohash: string): boolean {
    return this.tracks.get(infohash)?.complete === true;
  }
  list(): LocalTrack[] {
    return [...this.tracks.values()].map((t) => ({ ...t }));
  }

  // ---- mutations (serialized) ----
  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  init(): Promise<void> {
    return this.enqueue(async () => {
      const rows = await this.storage.loadIndex();
      this.tracks = new Map(rows.map((r) => [r.infohash, r]));
      await this.purgeStaleLocked();
      await this.enforceLocked();
    });
  }

  /** Incomplete downloads older than 24 h are purged (plan.md section 5). */
  purgeStale(): Promise<string[]> {
    return this.enqueue(() => this.purgeStaleLocked());
  }

  private async purgeStaleLocked(): Promise<string[]> {
    const now = this.now();
    const stale = [...this.tracks.values()].filter(
      (t) =>
        !t.complete &&
        t.pool !== 'pinned' &&
        now - t.addedAt > INCOMPLETE_PURGE_MS &&
        !this.protectedHashes.has(t.infohash),
    );
    for (const t of stale) await this.removeLocked(t.infohash);
    return stale.map((t) => t.infohash);
  }

  /**
   * Mark which tracks are currently playing / queued next. They are never evicted.
   * A protected `donated` track is promoted to `hot`: the user is listening to it now, and a
   * track that can't be evicted must not sit inside the (evictable) donation budget.
   */
  setProtected(infohashes: Iterable<string>): Promise<void> {
    const next = new Set(infohashes);
    return this.enqueue(async () => {
      this.protectedHashes = next;
      for (const h of next) {
        const t = this.tracks.get(h);
        if (t?.pool === 'donated') await this.saveLocked({ ...t, pool: 'hot' });
      }
    });
  }

  setPolicy(policy: EvictionPolicy): void {
    this.policy = policy;
  }

  /**
   * Change the cap (and optionally donated budget), evicting down to it.
   * Refused if pinned + protected bytes alone don't fit; pinned is never touched.
   */
  setCap(
    capBytes: number,
    donatedCapBytes = this.donatedCap,
  ): Promise<Result<{ evicted: string[] }, CacheError>> {
    return this.enqueue(async () => {
      const cap = Math.max(0, capBytes);
      const floor = this.untouchableBytes();
      if (floor > cap) return err('pinned-exceeds-cap' as const);
      this.cap = cap;
      this.donatedCap = Math.min(cap, Math.max(0, donatedCapBytes));
      const evicted = await this.enforceLocked();
      return ok({ evicted });
    });
  }

  /**
   * Make room for `sizeBytes` and register the track as an (incomplete) download.
   * On `does-not-fit` nothing was changed and the caller should stream without caching.
   */
  reserve(
    infohash: string,
    sizeBytes: number,
    requestedPool: Pool,
  ): Promise<Result<ReserveOk, CacheError>> {
    return this.enqueue(async () => {
      // A track the user is playing/queueing is never "donated", even if the network asked for it.
      const pool: Pool =
        requestedPool === 'donated' && this.protectedHashes.has(infohash) ? 'hot' : requestedPool;
      const existing = this.tracks.get(infohash);
      if (existing) {
        // Already cached/reserved. Re-requesting may only PROMOTE (donated < hot < pinned): a user
        // playing a pinned track must never demote it, and donations must not steal user tracks.
        const rank = { donated: 0, hot: 1, pinned: 2 } as const;
        if (rank[pool] <= rank[existing.pool]) return ok({ evicted: [] });
        return this.changePoolLocked(existing, pool);
      }
      const now = this.now();
      const size = Math.max(0, Math.floor(sizeBytes));

      if (pool === 'donated') {
        // Donations never evict the user's own tracks, and live inside their own budget.
        const freeable = this.freeableBytes(['donated']);
        if (this.poolUsage('donated') - freeable + size > this.donatedCap)
          return err('donation-budget' as const);
        if (this.usageBytes - freeable + size > this.cap) return err('does-not-fit' as const);
        const need = Math.max(
          this.poolUsage('donated') + size - this.donatedCap,
          this.usageBytes + size - this.cap,
        );
        const evicted = await this.evictLocked(need, ['donated']);
        await this.saveLocked({
          infohash,
          sizeBytes: size,
          complete: false,
          pool,
          lastPlayedAt: now,
          playCount: 0,
          addedAt: now,
        });
        return ok({ evicted });
      }

      if (pool === 'pinned' && this.untouchableBytes() + size > this.cap)
        return err('pinned-exceeds-cap' as const);
      // Check feasibility BEFORE evicting anything, so a failed reserve leaves the cache untouched.
      if (this.usageBytes - this.freeableBytes(['hot', 'donated']) + size > this.cap)
        return err('does-not-fit' as const);
      const evicted = await this.evictLocked(this.usageBytes + size - this.cap, ['hot', 'donated']);
      await this.saveLocked({
        infohash,
        sizeBytes: size,
        complete: false,
        pool,
        lastPlayedAt: now,
        playCount: 0,
        addedAt: now,
      });
      return ok({ evicted });
    });
  }

  markComplete(infohash: string, actualSizeBytes?: number): Promise<Result<void, CacheError>> {
    return this.enqueue(async () => {
      const t = this.tracks.get(infohash);
      if (!t) return err('not-found' as const);
      // The reservation was an upper-bound estimate; a smaller real size just frees room.
      // A larger one is clamped to the reservation so usage can't silently exceed the cap.
      const size =
        actualSizeBytes == null ? t.sizeBytes : Math.min(t.sizeBytes, Math.max(0, actualSizeBytes));
      await this.saveLocked({ ...t, complete: true, sizeBytes: size });
      return ok(undefined);
    });
  }

  /** Record that a track was played (recency + frequency inputs to the score). */
  recordPlay(infohash: string): Promise<Result<void, CacheError>> {
    return this.enqueue(async () => {
      const t = this.tracks.get(infohash);
      if (!t) return err('not-found' as const);
      await this.saveLocked({ ...t, lastPlayedAt: this.now(), playCount: t.playCount + 1 });
      return ok(undefined);
    });
  }

  setSeederHint(infohash: string, seeders: number): Promise<void> {
    return this.enqueue(async () => {
      const t = this.tracks.get(infohash);
      if (t) await this.saveLocked({ ...t, seederCountHint: Math.max(0, Math.floor(seeders)) });
    });
  }

  pin(infohash: string): Promise<Result<void, CacheError>> {
    return this.enqueue(async () => {
      const t = this.tracks.get(infohash);
      if (!t) return err('not-found' as const);
      const r = await this.changePoolLocked(t, 'pinned');
      return r.ok ? ok(undefined) : r;
    });
  }

  /** Unpinned tracks become `hot` (so they age out normally). */
  unpin(infohash: string): Promise<Result<void, CacheError>> {
    return this.enqueue(async () => {
      const t = this.tracks.get(infohash);
      if (!t) return err('not-found' as const);
      if (t.pool === 'pinned') await this.saveLocked({ ...t, pool: 'hot' });
      return ok(undefined);
    });
  }

  remove(infohash: string): Promise<void> {
    return this.enqueue(() => this.removeLocked(infohash));
  }

  /** "Clear cache": drops hot + donated; keeps pinned. */
  clearCache(): Promise<string[]> {
    return this.enqueue(async () => {
      const gone = [...this.tracks.values()].filter(
        (t) => t.pool !== 'pinned' && !this.protectedHashes.has(t.infohash),
      );
      for (const t of gone) await this.removeLocked(t.infohash);
      return gone.map((t) => t.infohash);
    });
  }

  /** "Clear everything": drops all tracks including pinned. */
  clearAll(): Promise<void> {
    return this.enqueue(async () => {
      for (const h of [...this.tracks.keys()]) await this.removeLocked(h);
    });
  }

  // ---- internals (must run inside the queue) ----

  /** Bytes that eviction could free from the given pools right now. */
  private freeableBytes(pools: Pool[]): number {
    let n = 0;
    for (const t of this.tracks.values()) {
      if (t.pool !== 'pinned' && pools.includes(t.pool) && !this.protectedHashes.has(t.infohash))
        n += t.sizeBytes;
    }
    return n;
  }

  /** Bytes that can never be evicted: pinned plus protected. */
  private untouchableBytes(): number {
    let n = 0;
    for (const t of this.tracks.values())
      if (t.pool === 'pinned' || this.protectedHashes.has(t.infohash)) n += t.sizeBytes;
    return n;
  }

  private async changePoolLocked(
    t: LocalTrack,
    pool: Pool,
  ): Promise<Result<ReserveOk, CacheError>> {
    if (t.pool === pool) return ok({ evicted: [] });
    if (
      pool === 'pinned' &&
      this.untouchableBytes() + (this.protectedHashes.has(t.infohash) ? 0 : t.sizeBytes) > this.cap
    ) {
      return err('pinned-exceeds-cap' as const);
    }
    if (pool === 'donated' && this.poolUsage('donated') + t.sizeBytes > this.donatedCap)
      return err('donation-budget' as const);
    await this.saveLocked({ ...t, pool });
    return ok({ evicted: [] });
  }

  private async enforceLocked(): Promise<string[]> {
    const evicted: string[] = [];
    evicted.push(...(await this.evictLocked(this.usageBytes - this.cap, ['hot', 'donated'])));
    evicted.push(
      ...(await this.evictLocked(this.poolUsage('donated') - this.donatedCap, ['donated'])),
    );
    return evicted;
  }

  private async evictLocked(bytesNeeded: number, pools: Pool[]): Promise<string[]> {
    const victims = chooseEvictions({
      tracks: [...this.tracks.values()],
      protectedHashes: this.protectedHashes,
      evictablePools: pools,
      bytesNeeded,
      policy: this.policy,
      now: this.now(),
      config: this.scoreConfig,
    });
    for (const h of victims) await this.removeLocked(h);
    return victims;
  }

  private async saveLocked(t: LocalTrack): Promise<void> {
    // Persist first, then update memory, so a failed write can't leave us believing in a phantom row.
    await this.storage.save(t);
    this.tracks.set(t.infohash, t);
  }

  private async removeLocked(infohash: string): Promise<void> {
    if (!this.tracks.has(infohash)) return;
    await this.storage.remove(infohash);
    this.tracks.delete(infohash);
  }
}
