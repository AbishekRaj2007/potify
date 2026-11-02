/**
 * Limits for the public swarm, where the other side is a stranger. These bound how much memory, storage and CPU
 * anyone in the room can make us spend (a verified signature only proves a catalog is intact, not that it is small).
 */
export const PUBLIC_LIMITS = {
  /** Catalogs from different publishers we keep from the public swarm. */
  maxChannels: 100,
  /** Songs accepted from one public catalog (nearby catalogs allow 300; strangers get less). */
  maxTracksPerChannel: 100,
  /** Catalog messages accepted from ONE peer: a burst, then a slow refill. */
  burst: 5,
  refillPerMinute: 6,
} as const;

/** Token bucket: `take()` is true while the sender is within its rate. Time is injected so tests are deterministic. */
export class RateLimiter {
  private tokens: number;
  private last: number;
  constructor(
    private readonly burst: number,
    private readonly refillPerMs: number,
    private readonly now: () => number = Date.now,
  ) {
    this.tokens = burst;
    this.last = now();
  }
  take(): boolean {
    const t = this.now();
    this.tokens = Math.min(this.burst, this.tokens + (t - this.last) * this.refillPerMs);
    this.last = t;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

export const publicPeerLimiter = (now?: () => number): RateLimiter =>
  new RateLimiter(PUBLIC_LIMITS.burst, PUBLIC_LIMITS.refillPerMinute / 60_000, now);
