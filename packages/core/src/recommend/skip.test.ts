import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { isSkip } from './skip';

describe('isSkip', () => {
  it('moving on after a few seconds of a normal song is a skip', () => {
    expect(isSkip({ listenedMs: 8_000, durationS: 200 })).toBe(true);
  });

  it('a play that counted (30 s or more) is never a skip', () => {
    expect(isSkip({ listenedMs: 30_000, durationS: 200 })).toBe(false);
    expect(isSkip({ listenedMs: 120_000, durationS: 200 })).toBe(false);
  });

  it('under a second says nothing', () => {
    expect(isSkip({ listenedMs: 400, durationS: 200 })).toBe(false);
    expect(isSkip({ listenedMs: 0, durationS: 200 })).toBe(false);
  });

  it('a short song is skipped only if left before halfway', () => {
    expect(isSkip({ listenedMs: 5_000, durationS: 20 })).toBe(true);
    expect(isSkip({ listenedMs: 12_000, durationS: 20 })).toBe(false);
    expect(isSkip({ listenedMs: 20_000, durationS: 20 })).toBe(false); // played to the end
  });

  it('with an unknown length it falls back to the 30 s rule', () => {
    expect(isSkip({ listenedMs: 10_000, durationS: 0 })).toBe(true);
    expect(isSkip({ listenedMs: 31_000, durationS: Number.NaN })).toBe(false);
  });

  it('ignores values that are not numbers', () => {
    expect(isSkip({ listenedMs: Number.NaN, durationS: 100 })).toBe(false);
  });

  it('property: a skip and a counted play never overlap', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 600_000 }),
        fc.integer({ min: 0, max: 900 }),
        (ms, d) => {
          if (ms >= 30_000) expect(isSkip({ listenedMs: ms, durationS: d })).toBe(false);
        },
      ),
    );
  });
});
