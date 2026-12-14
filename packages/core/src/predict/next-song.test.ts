import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { DAY_MS, HALF_LIFE_MS } from '../recommend/decay';
import {
  buildNextSongModel,
  confidentPrediction,
  DEFAULT_MAX_GAP_MS,
  predictNext,
  type PlayEvent,
} from './next-song';

const MIN = 60_000;
const NOW = 1_000 * DAY_MS;
/** Plays one after another, 4 minutes apart, ending at `end`. */
const session = (ids: string[], end = NOW): PlayEvent[] =>
  ids.map((infohash, i) => ({ infohash, at: end - (ids.length - 1 - i) * 4 * MIN }));

describe('buildNextSongModel', () => {
  it('counts which song followed which', () => {
    const m = buildNextSongModel(
      [...session(['a', 'b', 'c'], NOW - DAY_MS), ...session(['a', 'b'])],
      {
        now: NOW,
      },
    );
    expect(Object.keys(m.from.a ?? {})).toEqual(['b']);
    expect(m.from.a?.b).toBeGreaterThan(1.9);
    expect(Object.keys(m.from.b ?? {})).toEqual(['c']);
  });

  it('ignores the order the plays are given in', () => {
    const plays = session(['a', 'b', 'c', 'a', 'c']);
    const m1 = buildNextSongModel(plays, { now: NOW });
    const m2 = buildNextSongModel([...plays].reverse(), { now: NOW });
    expect(m2).toEqual(m1);
  });

  it('does not link plays with a long break between them', () => {
    const plays: PlayEvent[] = [
      { infohash: 'a', at: NOW - DEFAULT_MAX_GAP_MS - 1 },
      { infohash: 'b', at: NOW },
    ];
    expect(buildNextSongModel(plays, { now: NOW }).from.a).toBeUndefined();
  });

  it('never predicts the same song again (it is already on the device)', () => {
    const m = buildNextSongModel(session(['a', 'a', 'a']), { now: NOW });
    expect(m.from.a).toBeUndefined();
  });

  it('lets recent habits outweigh old ones', () => {
    const old = session(['a', 'b'], NOW - 3 * HALF_LIFE_MS);
    const old2 = session(['a', 'b'], NOW - 3 * HALF_LIFE_MS - DAY_MS);
    const recent = session(['a', 'c']);
    const [top] = predictNext(buildNextSongModel([...old, ...old2, ...recent], { now: NOW }), 'a');
    expect(top?.infohash).toBe('c');
  });

  it('skips broken entries instead of failing', () => {
    const plays = [
      { infohash: 'a', at: NOW - MIN },
      { infohash: '', at: NOW },
      { infohash: 'b', at: Number.NaN },
      { infohash: 'c', at: NOW },
    ];
    expect(predictNext(buildNextSongModel(plays, { now: NOW }), 'a')[0]?.infohash).toBe('c');
  });
});

describe('predictNext', () => {
  const m = buildNextSongModel(
    [
      ...session(['a', 'b']),
      ...session(['a', 'b'], NOW - DAY_MS),
      ...session(['a', 'c'], NOW - 2 * DAY_MS),
    ],
    { now: NOW },
  );

  it('ranks by how often a song followed, with probabilities that add up to 1', () => {
    const p = predictNext(m, 'a');
    expect(p.map((x) => x.infohash)).toEqual(['b', 'c']);
    expect(p.reduce((s, x) => s + x.probability, 0)).toBeCloseTo(1);
  });

  it('keeps honest probabilities when songs are excluded', () => {
    const p = predictNext(m, 'a', { exclude: ['b'] });
    expect(p.map((x) => x.infohash)).toEqual(['c']);
    expect(p[0]?.probability).toBeLessThan(0.5);
  });

  it('knows nothing about an unseen song', () => {
    expect(predictNext(m, 'zzz')).toEqual([]);
  });

  it('property: probabilities are within [0, 1], sum to at most 1, and come sorted', () => {
    const ids = fc.constantFrom('a', 'b', 'c', 'd', 'e');
    fc.assert(
      fc.property(
        fc.array(fc.record({ infohash: ids, at: fc.integer({ min: 0, max: 400 * MIN }) }), {
          maxLength: 60,
        }),
        ids,
        (plays, cur) => {
          const p = predictNext(buildNextSongModel(plays, { now: 400 * MIN }), cur);
          let sum = 0;
          for (let i = 0; i < p.length; i++) {
            const x = p[i];
            if (!x) continue;
            expect(x.probability).toBeGreaterThanOrEqual(0);
            expect(x.probability).toBeLessThanOrEqual(1 + 1e-9);
            expect(x.infohash).not.toBe(cur);
            if (i > 0)
              expect(x.probability).toBeLessThanOrEqual((p[i - 1]?.probability ?? 1) + 1e-12);
            sum += x.probability;
          }
          expect(sum).toBeLessThanOrEqual(1 + 1e-9);
        },
      ),
    );
  });
});

describe('confidentPrediction', () => {
  it('says "I don\'t know" for a single accident or a coin flip', () => {
    const once = predictNext(buildNextSongModel(session(['a', 'b']), { now: NOW }), 'a');
    expect(confidentPrediction(once)).toBeNull(); // weight 1 < 1.5
    expect(
      confidentPrediction([
        { infohash: 'b', probability: 0.34, weight: 5 },
        { infohash: 'c', probability: 0.33, weight: 5 },
      ]),
    ).toBeNull();
  });

  it('answers when a habit is clear', () => {
    const habit = [0, 1, 2].flatMap((d) => session(['a', 'b'], NOW - d * DAY_MS));
    expect(
      confidentPrediction(predictNext(buildNextSongModel(habit, { now: NOW }), 'a'))?.infohash,
    ).toBe('b');
  });
});
