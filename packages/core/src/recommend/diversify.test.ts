import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { diversify } from './diversify';
import { normKey } from './keys';
import type { Candidate } from './types';

const c = (n: number, artist: string): Candidate => ({
  infohash: n.toString(16).padStart(40, '0'),
  title: `S${n}`,
  artist,
});

describe('diversify', () => {
  it('keeps at most N songs per artist and preserves the order', () => {
    const list = [c(1, 'A'), c(2, 'A'), c(3, 'A'), c(4, 'B'), c(5, 'A'), c(6, 'B')];
    expect(diversify(list, { maxPerArtist: 2, limit: 10 }).map((x) => x.title)).toEqual([
      'S1',
      'S2',
      'S4',
      'S6',
    ]);
  });

  it('stops at the limit', () => {
    const list = [c(1, 'A'), c(2, 'B'), c(3, 'C'), c(4, 'D')];
    expect(diversify(list, { maxPerArtist: 1, limit: 2 })).toHaveLength(2);
  });

  it('treats "Daft Punk" and " daft  PUNK" as one artist', () => {
    const list = [c(1, 'Daft Punk'), c(2, ' daft  PUNK')];
    expect(diversify(list, { maxPerArtist: 1, limit: 5 })).toHaveLength(1);
  });

  it('never groups songs that have no artist name', () => {
    const list = [c(1, ''), c(2, ''), c(3, '  ')];
    expect(diversify(list, { maxPerArtist: 1, limit: 5 })).toHaveLength(3);
  });

  it('property: respects both caps and only returns songs from the input, in input order', () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom('A', 'B', 'C', 'a ', ''), { maxLength: 40 }),
        fc.integer({ min: 1, max: 4 }),
        fc.integer({ min: 0, max: 20 }),
        (artists, maxPerArtist, limit) => {
          const list = artists.map((a, i) => c(i, a));
          const out = diversify(list, { maxPerArtist, limit });
          expect(out.length).toBeLessThanOrEqual(limit);
          const counts = new Map<string, number>();
          for (const x of out) {
            const k = normKey(x.artist);
            if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
          }
          for (const n of counts.values()) expect(n).toBeLessThanOrEqual(maxPerArtist);
          const idx = out.map((x) => list.indexOf(x));
          expect(idx).toEqual([...idx].sort((a, b) => a - b));
        },
      ),
    );
  });
});
