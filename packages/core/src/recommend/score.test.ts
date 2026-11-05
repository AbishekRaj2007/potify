import { describe, expect, it } from 'vitest';
import { DAY_MS } from './decay';
import { buildProfile } from './profile';
import { rank, scoreCandidate, squash } from './score';
import type { Candidate, Signal } from './types';

const NOW = Date.UTC(2026, 10, 5);
const cand = (n: number, over: Partial<Candidate> = {}): Candidate => ({
  infohash: n.toString(16).padStart(40, '0'),
  title: `Song ${n}`,
  artist: 'Someone',
  ...over,
});
const sig = (kind: Signal['kind'], c: Candidate, over: Partial<Signal> = {}): Signal => ({
  kind,
  at: NOW,
  infohash: c.infohash,
  artist: c.artist,
  album: c.album,
  ...over,
});

describe('scoreCandidate', () => {
  it('scores 0 for everything when nothing is known, except the fast-start boost', () => {
    const p = buildProfile([], NOW);
    const s = scoreCandidate(cand(1), p, NOW);
    expect([s.taste, s.repeat, s.fastStart, s.total]).toEqual([0, 0, 0, 0]);
  });

  it('prefers a song by an artist you play', () => {
    const liked = cand(1, { artist: 'Loved' });
    const other = cand(2, { artist: 'Stranger' });
    const p = buildProfile([sig('play', liked, { infohash: 'x'.repeat(40) })], NOW);
    expect(scoreCandidate(liked, p, NOW).total).toBeGreaterThan(
      scoreCandidate(other, p, NOW).total,
    );
  });

  it('a like lifts the artist more than a play, and a skip lowers it', () => {
    const c = cand(1, { artist: 'A' });
    const gone = { infohash: 'y'.repeat(40) };
    const play = scoreCandidate(c, buildProfile([sig('play', c, gone)], NOW), NOW).total;
    const like = scoreCandidate(c, buildProfile([sig('like', c, gone)], NOW), NOW).total;
    const skip = scoreCandidate(c, buildProfile([sig('skip', c, gone)], NOW), NOW).total;
    expect(like).toBeGreaterThan(play);
    expect(skip).toBeLessThan(0);
  });

  it('penalises a song played a moment ago, and forgives it over time', () => {
    const c = cand(1);
    const fresh = scoreCandidate(c, buildProfile([sig('play', c)], NOW), NOW);
    const old = scoreCandidate(
      c,
      buildProfile([sig('play', c, { at: NOW - 30 * DAY_MS })], NOW),
      NOW,
    );
    expect(fresh.repeat).toBeGreaterThan(old.repeat);
    expect(old.repeat).toBeLessThan(0.01);
  });

  it('boosts songs that start sooner: on this device, or shared by several people', () => {
    const p = buildProfile([], NOW);
    const plain = scoreCandidate(cand(1), p, NOW).fastStart;
    expect(scoreCandidate(cand(1, { onDevice: true }), p, NOW).fastStart).toBeGreaterThan(plain);
    expect(scoreCandidate(cand(1, { sharers: 4 }), p, NOW).fastStart).toBeGreaterThan(plain);
  });

  it('stops counting sharers after "plenty", so popularity cannot crowd out taste', () => {
    const p = buildProfile([], NOW);
    expect(scoreCandidate(cand(1, { sharers: 5 }), p, NOW).fastStart).toBeCloseTo(
      scoreCandidate(cand(1, { sharers: 500 }), p, NOW).fastStart,
    );
  });

  it('never suggests a song marked "Not interested"', () => {
    const c = cand(1);
    const p = buildProfile([sig('hide', c)], NOW);
    expect(scoreCandidate(c, p, NOW).excluded).toBe(true);
  });
});

describe('squash', () => {
  it('keeps the sign and grows slower than its input', () => {
    expect(squash(-2)).toBeLessThan(0);
    expect(squash(20)).toBeLessThan(20);
    expect(squash(20)).toBeGreaterThan(squash(2));
    expect(squash(0)).toBe(0);
  });
});

describe('rank', () => {
  it('orders best first, drops hidden songs, and breaks ties by infohash', () => {
    const a = cand(1, { artist: 'Loved' });
    const b = cand(2, { artist: 'Loved' });
    const c = cand(3, { artist: 'Cold' });
    const d = cand(4, { artist: 'Loved' });
    const p = buildProfile([sig('like', a, { infohash: 'z'.repeat(40) }), sig('hide', d)], NOW);
    const out = rank([c, b, d, a], p, NOW).map((r) => r.item.title);
    expect(out).toEqual(['Song 1', 'Song 2', 'Song 3']); // 1 and 2 tie on taste: lower infohash first
  });
});
