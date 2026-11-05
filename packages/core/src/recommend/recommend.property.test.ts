import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { DAY_MS } from './decay';
import { buildProfile } from './profile';
import { scoreCandidate } from './score';
import { LIMITS, MIN_SECTION_ITEMS, buildSections } from './sections';
import type { Candidate, Signal } from './types';

const NOW = Date.UTC(2026, 10, 5);
const hash = (n: number) => n.toString(16).padStart(40, '0');

const artist = fc.constantFrom('A', 'B', 'C', 'a ', '');
const album = fc.constantFrom('X', 'Y', null, '');

const signal = fc.record({
  kind: fc.constantFrom('play', 'like', 'skip', 'hide'),
  at: fc.integer({ min: NOW - 400 * DAY_MS, max: NOW + DAY_MS }),
  infohash: fc.integer({ min: 0, max: 14 }).map(hash),
  artist,
  album,
}) as fc.Arbitrary<Signal>;

// candidates with unique infohashes, as the catalog guarantees
const pool = fc.uniqueArray(fc.integer({ min: 0, max: 14 }), { maxLength: 15 }).chain((ids) =>
  fc.tuple(
    ...ids.map((n) =>
      fc.record({
        infohash: fc.constant(hash(n)),
        title: fc.constant(`Song ${n}`),
        artist,
        album,
        sharers: fc.integer({ min: 0, max: 8 }),
        onDevice: fc.boolean(),
      }),
    ),
  ),
) as fc.Arbitrary<Candidate[]>;

const signals = fc.array(signal, { maxLength: 40 });

describe('recommender invariants', () => {
  it('no song is in two shelves, none is hidden, every item is on offer, and shelves respect their size', () => {
    fc.assert(
      fc.property(pool, signals, (cands, sigs) => {
        const p = buildProfile(sigs, NOW);
        const sections = buildSections(cands, p, NOW);
        const seen = new Set<string>();
        const offered = new Set(cands.map((c) => c.infohash));
        const limit = {
          'jump-back-in': LIMITS.jumpBackIn,
          'because-you-played': LIMITS.because,
          'more-from-artists': LIMITS.moreFromArtists,
          'popular-in-swarm': LIMITS.popular,
        };
        for (const s of sections) {
          expect(s.items.length).toBeGreaterThanOrEqual(MIN_SECTION_ITEMS);
          expect(s.items.length).toBeLessThanOrEqual(limit[s.id]);
          for (const { item } of s.items) {
            expect(seen.has(item.infohash)).toBe(false);
            seen.add(item.infohash);
            expect(p.hidden.has(item.infohash)).toBe(false);
            expect(offered.has(item.infohash)).toBe(true);
          }
        }
      }),
    );
  });

  it('gives the same shelves whatever order the songs and signals arrive in', () => {
    fc.assert(
      fc.property(pool, signals, fc.integer(), (cands, sigs, seed) => {
        const shuffle = <T>(xs: T[]): T[] => {
          const out = [...xs];
          let s = seed >>> 0;
          for (let i = out.length - 1; i > 0; i--) {
            s = (s * 1664525 + 1013904223) >>> 0;
            const j = s % (i + 1);
            [out[i], out[j]] = [out[j] as T, out[i] as T];
          }
          return out;
        };
        const shape = (c: Candidate[], s: Signal[]) =>
          buildSections(c, buildProfile(s, NOW), NOW).map((x) => [
            x.id,
            x.items.map((i) => i.item.infohash),
          ]);
        expect(shape(shuffle(cands), shuffle(sigs))).toEqual(shape(cands, sigs));
      }),
    );
  });

  it('every score is a finite number, whatever the history', () => {
    fc.assert(
      fc.property(pool, signals, (cands, sigs) => {
        const p = buildProfile(sigs, NOW);
        for (const c of cands) {
          const s = scoreCandidate(c, p, NOW);
          expect(Number.isFinite(s.total)).toBe(true);
          expect(Number.isFinite(s.taste)).toBe(true);
        }
      }),
    );
  });

  it('liking a song never lowers any song by that artist, and a skip never raises it', () => {
    fc.assert(
      fc.property(pool, signals, fc.integer({ min: 15, max: 30 }), (cands, sigs, n) => {
        for (const c of cands) {
          const like: Signal = {
            kind: 'like',
            at: NOW,
            infohash: hash(n),
            artist: c.artist,
            album: c.album,
          };
          const skip: Signal = { ...like, kind: 'skip' };
          const base = scoreCandidate(c, buildProfile(sigs, NOW), NOW).total;
          const liked = scoreCandidate(c, buildProfile([...sigs, like], NOW), NOW).total;
          const skipped = scoreCandidate(c, buildProfile([...sigs, skip], NOW), NOW).total;
          expect(liked).toBeGreaterThanOrEqual(base - 1e-9);
          expect(skipped).toBeLessThanOrEqual(base + 1e-9);
        }
      }),
    );
  });

  it('a new listener never gets anything but the swarm shelf', () => {
    fc.assert(
      fc.property(pool, (cands) => {
        for (const s of buildSections(cands, buildProfile([], NOW), NOW))
          expect(s.id).toBe('popular-in-swarm');
      }),
    );
  });
});
