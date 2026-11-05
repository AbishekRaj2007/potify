import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { DAY_MS, HALF_LIFE_MS, recencyWeight } from './decay';

describe('recencyWeight', () => {
  it('is 1 now, 0.5 after one half-life, 0.25 after two', () => {
    expect(recencyWeight(0)).toBe(1);
    expect(recencyWeight(HALF_LIFE_MS)).toBeCloseTo(0.5);
    expect(recencyWeight(2 * HALF_LIFE_MS)).toBeCloseTo(0.25);
  });

  it('counts a signal from the future (a wrong clock) as new, never as more than new', () => {
    expect(recencyWeight(-5 * DAY_MS)).toBe(1);
  });

  it('counts nothing for values that are not numbers', () => {
    expect(recencyWeight(Number.NaN)).toBe(0);
    expect(recencyWeight(Number.POSITIVE_INFINITY)).toBe(0);
    expect(recencyWeight(DAY_MS, 0)).toBe(0);
  });

  it('property: always within [0, 1] and never increases as a signal ages', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10 * 365 * DAY_MS }),
        fc.integer({ min: 0, max: 365 * DAY_MS }),
        (age, extra) => {
          const a = recencyWeight(age);
          const b = recencyWeight(age + extra);
          expect(a).toBeGreaterThanOrEqual(0);
          expect(a).toBeLessThanOrEqual(1);
          expect(b).toBeLessThanOrEqual(a);
        },
      ),
    );
  });
});
