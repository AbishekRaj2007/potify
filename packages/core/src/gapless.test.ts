import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  PREROLL_LEAD_S,
  PREROLL_LEAD_SAVING_S,
  isDataSaving,
  prerollLeadS,
  shouldPreroll,
  type PrerollInput,
} from './gapless';
import { MAX_CROSSFADE_S, shouldStartCrossfade } from './crossfade';

const base: PrerollInput = {
  gapless: true,
  crossfadeS: 0,
  durationS: 200,
  currentTimeS: 190,
  paused: false,
  currentId: 'a',
  nextId: 'b',
  sleepStopsAtEnd: false,
};

describe('shouldPreroll', () => {
  it('loads the next song within the lead before the end', () => {
    expect(shouldPreroll(base)).toBe(true);
    expect(shouldPreroll({ ...base, currentTimeS: 200 - PREROLL_LEAD_S - 1 })).toBe(false);
  });

  it('starts earlier by the crossfade length, and a crossfade alone is enough to preroll', () => {
    const at = 200 - PREROLL_LEAD_S - 5;
    expect(shouldPreroll({ ...base, currentTimeS: at })).toBe(false);
    expect(shouldPreroll({ ...base, currentTimeS: at, crossfadeS: 6 })).toBe(true);
    expect(shouldPreroll({ ...base, gapless: false, crossfadeS: 6 })).toBe(true);
  });

  it('does nothing when off, paused, at the end of the queue, on repeat-one, or before a sleep stop', () => {
    expect(shouldPreroll({ ...base, gapless: false })).toBe(false);
    expect(shouldPreroll({ ...base, paused: true })).toBe(false);
    expect(shouldPreroll({ ...base, nextId: null })).toBe(false);
    expect(shouldPreroll({ ...base, nextId: 'a' })).toBe(false);
    expect(shouldPreroll({ ...base, sleepStopsAtEnd: true })).toBe(false);
  });

  it('handles short songs, unknown durations and the very start or end', () => {
    expect(shouldPreroll({ ...base, durationS: 8, currentTimeS: 1 })).toBe(true);
    expect(shouldPreroll({ ...base, durationS: 8, currentTimeS: 0 })).toBe(false);
    expect(shouldPreroll({ ...base, durationS: Number.NaN })).toBe(false);
    expect(shouldPreroll({ ...base, durationS: Infinity })).toBe(false);
    expect(shouldPreroll({ ...base, currentTimeS: 200 })).toBe(false);
  });

  it('waits for the last 5 s when the connection saves data', () => {
    const at = 200 - PREROLL_LEAD_SAVING_S - 1;
    expect(shouldPreroll({ ...base, currentTimeS: at })).toBe(true);
    expect(shouldPreroll({ ...base, currentTimeS: at, dataSaving: true })).toBe(false);
    expect(shouldPreroll({ ...base, currentTimeS: 197, dataSaving: true })).toBe(true);
    expect(prerollLeadS(6, true)).toBe(PREROLL_LEAD_SAVING_S + 6);
  });

  it('data saver, metered and cellular save data; slow or unknown connections do not', () => {
    expect(isDataSaving({ saveData: true })).toBe(true);
    expect(isDataSaving({ metered: true })).toBe(true);
    expect(isDataSaving({ type: 'cellular' })).toBe(true);
    expect(isDataSaving({ type: 'wifi' })).toBe(false);
    expect(isDataSaving(undefined)).toBe(false);
    expect(isDataSaving(null)).toBe(false);
  });

  it('the lead is clamped to the longest crossfade', () => {
    expect(prerollLeadS(-4)).toBe(PREROLL_LEAD_S);
    expect(prerollLeadS(99)).toBe(PREROLL_LEAD_S + MAX_CROSSFADE_S);
    expect(prerollLeadS(Number.NaN)).toBe(PREROLL_LEAD_S);
  });

  it('whenever a crossfade starts, the next song was already due to preroll', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: MAX_CROSSFADE_S }),
        fc.double({ min: 1, max: 600, noNaN: true }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (fade, duration, frac) => {
          const i = {
            ...base,
            crossfadeS: fade,
            durationS: duration,
            currentTimeS: duration * frac,
          };
          if (shouldStartCrossfade(i)) expect(shouldPreroll({ ...i, gapless: false })).toBe(true);
        },
      ),
    );
  });
});
