import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  MAX_SLEEP_MINUTES,
  SLEEP_FADE_MS,
  checkSleep,
  formatRemaining,
  remainingMs,
  sleepAfter,
  sleepAtEndOfTrack,
  sleepOff,
  stopsAtTrackEnd,
} from './sleep-timer';

const T0 = 1_700_000_000_000;

describe('sleep timer', () => {
  it('ends the given number of minutes after it was set', () => {
    const t = sleepAfter(30, T0);
    expect(t).toEqual({ kind: 'after', minutes: 30, endsAt: T0 + 30 * 60_000 });
    expect(remainingMs(t, T0 + 60_000)).toBe(29 * 60_000);
    expect(remainingMs(t, T0 + 31 * 60_000)).toBe(0);
  });

  it('rejects bad durations', () => {
    for (const bad of [0, -5, Number.NaN, Number.POSITIVE_INFINITY, MAX_SLEEP_MINUTES + 1])
      expect(() => sleepAfter(bad, T0)).toThrow(RangeError);
  });

  it('does nothing, then fades, then stops', () => {
    const t = sleepAfter(1, T0);
    expect(checkSleep(t, T0)).toEqual({ action: 'none' });
    expect(checkSleep(t, T0 + 60_000 - SLEEP_FADE_MS - 1)).toEqual({ action: 'none' });
    const mid = checkSleep(t, T0 + 60_000 - SLEEP_FADE_MS / 2);
    expect(mid).toEqual({ action: 'fade', volumeFactor: 0.25 });
    expect(checkSleep(t, T0 + 60_000)).toEqual({ action: 'stop' });
    // Checked late (throttled tab): still stops.
    expect(checkSleep(t, T0 + 10 * 60_000)).toEqual({ action: 'stop' });
  });

  it('off and end-of-track never fire on time', () => {
    for (const t of [sleepOff(), sleepAtEndOfTrack()]) {
      expect(checkSleep(t, T0 + 1e12)).toEqual({ action: 'none' });
      expect(remainingMs(t, T0)).toBeNull();
    }
  });

  it('only end-of-track stops at the end of a song', () => {
    expect(stopsAtTrackEnd(sleepAtEndOfTrack())).toBe(true);
    expect(stopsAtTrackEnd(sleepOff())).toBe(false);
    expect(stopsAtTrackEnd(sleepAfter(5, T0))).toBe(false);
  });

  it('a zero fade window stops without fading', () => {
    const t = sleepAfter(1, T0);
    expect(checkSleep(t, T0 + 59_999, 0)).toEqual({ action: 'none' });
    expect(checkSleep(t, T0 + 60_000, 0)).toEqual({ action: 'stop' });
  });

  it('property: the fade factor stays in [0, 1] and never rises as time passes', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: MAX_SLEEP_MINUTES }),
        fc.array(fc.integer({ min: 0, max: MAX_SLEEP_MINUTES * 60_000 + 60_000 }), {
          minLength: 2,
          maxLength: 40,
        }),
        (minutes, offsets) => {
          const t = sleepAfter(minutes, T0);
          const factor = (now: number) => {
            const d = checkSleep(t, now);
            return d.action === 'none' ? 1 : d.action === 'fade' ? d.volumeFactor : 0;
          };
          const times = offsets.map((o) => T0 + o).sort((a, b) => a - b);
          let prev = 1;
          for (const now of times) {
            const f = factor(now);
            expect(f).toBeGreaterThanOrEqual(0);
            expect(f).toBeLessThanOrEqual(1);
            expect(f).toBeLessThanOrEqual(prev);
            // Stops exactly when the end time is reached, not before.
            expect(checkSleep(t, now).action === 'stop').toBe(now >= t.endsAt);
            prev = f;
          }
        },
      ),
    );
  });

  it('formats the countdown, rounding up', () => {
    expect(formatRemaining(0)).toBe('0:00');
    expect(formatRemaining(1)).toBe('0:01');
    expect(formatRemaining(65_000)).toBe('1:05');
    expect(formatRemaining(3_750_000)).toBe('1:02:30');
    expect(formatRemaining(-50)).toBe('0:00');
  });
});
