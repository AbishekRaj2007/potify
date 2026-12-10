import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { crossfadeGains, shouldStartCrossfade, type CrossfadeStartInput } from './crossfade';

const base: CrossfadeStartInput = {
  crossfadeS: 6,
  durationS: 200,
  currentTimeS: 195,
  paused: false,
  currentId: 'a',
  nextId: 'b',
  sleepStopsAtEnd: false,
};

describe('shouldStartCrossfade', () => {
  it('starts within the last fade-length of a playing song', () => {
    expect(shouldStartCrossfade(base)).toBe(true);
    expect(shouldStartCrossfade({ ...base, currentTimeS: 190 })).toBe(false);
  });

  it('never fades when off, paused, at the end of the queue, on repeat-one, or before a sleep stop', () => {
    expect(shouldStartCrossfade({ ...base, crossfadeS: 0 })).toBe(false);
    expect(shouldStartCrossfade({ ...base, paused: true })).toBe(false);
    expect(shouldStartCrossfade({ ...base, nextId: null })).toBe(false);
    expect(shouldStartCrossfade({ ...base, nextId: 'a' })).toBe(false);
    expect(shouldStartCrossfade({ ...base, sleepStopsAtEnd: true })).toBe(false);
  });

  it('leaves short songs and unknown durations alone', () => {
    expect(shouldStartCrossfade({ ...base, durationS: 10, currentTimeS: 6 })).toBe(false);
    expect(shouldStartCrossfade({ ...base, durationS: Number.NaN })).toBe(false);
  });
});

describe('crossfadeGains', () => {
  it('is full-out / silent-in at the start, equal power in the middle, and the reverse at the end', () => {
    expect(crossfadeGains({ outRemainingS: 6, inElapsedS: 0, fadeS: 6 })).toEqual({
      out: 1,
      in: 0,
    });
    const mid = crossfadeGains({ outRemainingS: 3, inElapsedS: 3, fadeS: 6 });
    expect(mid.out).toBeCloseTo(Math.SQRT1_2);
    expect(mid.out ** 2 + mid.in ** 2).toBeCloseTo(1); // constant power: no dip in the middle
    expect(crossfadeGains({ outRemainingS: 0, inElapsedS: 6, fadeS: 6 })).toEqual({
      out: 0,
      in: 1,
    });
  });

  it('keeps the incoming song silent until it has really started', () => {
    expect(crossfadeGains({ outRemainingS: 2, inElapsedS: 0, fadeS: 6 }).in).toBe(0);
  });

  it('property: gains stay within [0, 1] and never go backwards as time passes', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -5, max: 20, noNaN: true }),
        fc.double({ min: 0, max: 5, noNaN: true }),
        fc.double({ min: 0.5, max: 12, noNaN: true }),
        (t, dt, fadeS) => {
          const a = crossfadeGains({ outRemainingS: fadeS - t, inElapsedS: t, fadeS });
          const b = crossfadeGains({ outRemainingS: fadeS - t - dt, inElapsedS: t + dt, fadeS });
          for (const g of [a.out, a.in, b.out, b.in]) {
            expect(g).toBeGreaterThanOrEqual(0);
            expect(g).toBeLessThanOrEqual(1);
          }
          expect(b.out).toBeLessThanOrEqual(a.out + 1e-12);
          expect(b.in).toBeGreaterThanOrEqual(a.in - 1e-12);
        },
      ),
    );
  });
});
