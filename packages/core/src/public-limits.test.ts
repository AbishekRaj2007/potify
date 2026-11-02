import { describe, expect, it } from 'vitest';
import { PUBLIC_LIMITS, RateLimiter, publicPeerLimiter } from './public-limits';

describe('RateLimiter', () => {
  it('allows a burst, then refuses, then refills over time', () => {
    let t = 0;
    const rl = new RateLimiter(3, 1 / 1000, () => t);
    expect([rl.take(), rl.take(), rl.take(), rl.take()]).toEqual([true, true, true, false]);
    t = 1000; // one token back
    expect(rl.take()).toBe(true);
    expect(rl.take()).toBe(false);
  });
  it('never refills past the burst size', () => {
    let t = 0;
    const rl = new RateLimiter(2, 1, () => t);
    t = 1_000_000;
    expect([rl.take(), rl.take(), rl.take()]).toEqual([true, true, false]);
  });
  it('the public limiter lets a flooding peer through only PUBLIC_LIMITS.burst times at once', () => {
    const t = 0;
    const rl = publicPeerLimiter(() => t);
    let ok = 0;
    for (let i = 0; i < 100; i++) if (rl.take()) ok++;
    expect(ok).toBe(PUBLIC_LIMITS.burst);
  });
});
