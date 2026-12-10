import { describe, expect, it } from 'vitest';
import { DAY_MS } from '../recommend/decay';
import { buildNextSongModel, type PlayEvent } from './next-song';
import { choosePredictedPrefetch, predictivePrefetchAllowed } from './prefetch-policy';

describe('predictivePrefetchAllowed', () => {
  it('allows fast unmetered connections and missing information', () => {
    expect(predictivePrefetchAllowed(undefined)).toEqual({ ok: true });
    expect(predictivePrefetchAllowed({ type: 'wifi', effectiveType: '4g' })).toEqual({ ok: true });
    expect(predictivePrefetchAllowed({})).toEqual({ ok: true });
  });

  it('refuses data saver, metered, slow and offline connections', () => {
    expect(predictivePrefetchAllowed({ saveData: true, type: 'wifi' })).toEqual({
      ok: false,
      reason: 'save-data',
    });
    expect(predictivePrefetchAllowed({ type: 'cellular' })).toMatchObject({ reason: 'metered' });
    expect(predictivePrefetchAllowed({ type: 'wifi', metered: true })).toMatchObject({
      reason: 'metered',
    });
    expect(predictivePrefetchAllowed({ effectiveType: '3g' })).toMatchObject({ reason: 'slow' });
    expect(predictivePrefetchAllowed({ type: 'none' })).toMatchObject({ reason: 'offline' });
  });
});

describe('choosePredictedPrefetch', () => {
  const NOW = 100 * DAY_MS;
  /** "a then b" `n` times and "a then c" `k` times, on different days. */
  const habit = (n: number, k: number): PlayEvent[] => {
    const out: PlayEvent[] = [];
    for (let i = 0; i < n + k; i++) {
      const at = NOW - i * DAY_MS;
      out.push({ infohash: 'a', at: at - 4 * 60_000 }, { infohash: i < n ? 'b' : 'c', at });
    }
    return out;
  };
  const base = {
    current: 'a',
    isCached: () => false,
    isAllowed: () => true,
  };

  it('picks a confident guess when the queue has nothing next', () => {
    const model = buildNextSongModel(habit(4, 1), { now: NOW });
    expect(choosePredictedPrefetch({ ...base, model })).toBe('b');
  });

  it('trusts the queue unless the person usually leaves it here', () => {
    const model = buildNextSongModel(habit(4, 1), { now: NOW });
    expect(choosePredictedPrefetch({ ...base, model, queueNext: 'b' })).toBeNull();
    // Queue says c, but after a they nearly always play b.
    expect(choosePredictedPrefetch({ ...base, model, queueNext: 'c' })).toBe('b');
  });

  it('does nothing when the guess is already on the device, blocked, or unsure', () => {
    const model = buildNextSongModel(habit(4, 1), { now: NOW });
    expect(choosePredictedPrefetch({ ...base, model, isCached: (h) => h === 'b' })).toBeNull();
    expect(choosePredictedPrefetch({ ...base, model, isAllowed: (h) => h !== 'b' })).toBeNull();
    // A three-way split: each guess is about one in three.
    const spread: PlayEvent[] = ['b', 'c', 'd'].flatMap((h, i) => [
      { infohash: 'a', at: NOW - i * 60_000 * 60 - 4 * 60_000 },
      { infohash: h, at: NOW - i * 60_000 * 60 },
    ]);
    const unsure = buildNextSongModel(
      [...spread, ...spread.map((p) => ({ ...p, at: p.at - DAY_MS }))],
      {
        now: NOW,
      },
    );
    expect(choosePredictedPrefetch({ ...base, model: unsure })).toBeNull();
  });
});
