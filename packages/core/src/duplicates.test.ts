import { describe, expect, it } from 'vitest';
import { collapseListings } from './duplicates';

const song = (infohash: string, sha256: string, title = 'S') => ({ infohash, sha256, title });

describe('collapseListings', () => {
  it('shows one row for a song several people share, and counts them', () => {
    const r = collapseListings([
      { track: song('a'.repeat(40), 'A'.repeat(64), 'first'), sharer: 'alice' },
      { track: song('a'.repeat(40), 'A'.repeat(64), 'second'), sharer: 'bob' },
      { track: song('a'.repeat(40), 'A'.repeat(64), 'third'), sharer: 'carol' },
    ]);
    expect(r.tracks.map((t) => t.title)).toEqual(['first']); // the first (highest-priority) listing is the one shown
    expect(r.sharers['a'.repeat(40)]).toBe(3);
  });

  it('counts a sharer once even if they list the song twice', () => {
    const r = collapseListings([
      { track: song('b'.repeat(40), 'B'.repeat(64)), sharer: 'alice' },
      { track: song('b'.repeat(40), 'B'.repeat(64)), sharer: 'alice' },
    ]);
    expect(r.sharers['b'.repeat(40)]).toBe(1);
  });

  it('keeps different songs apart and keeps input order', () => {
    const r = collapseListings([
      { track: song('1'.repeat(40), '1'.repeat(64), 'one'), sharer: 'x' },
      { track: song('2'.repeat(40), '2'.repeat(64), 'two'), sharer: 'x' },
    ]);
    expect(r.tracks.map((t) => t.title)).toEqual(['one', 'two']);
  });

  it('never lets a blocked file hash through, and does not count its sharers', () => {
    const r = collapseListings(
      [{ track: song('c'.repeat(40), 'C'.repeat(64)), sharer: 'x' }],
      new Set(['C'.repeat(64)]),
    );
    expect(r.tracks).toEqual([]);
    expect(r.sharers).toEqual({});
  });

  it('does not merge the same sha256 under different infohashes (nothing proves which swarm is real)', () => {
    const r = collapseListings([
      { track: song('d'.repeat(40), 'D'.repeat(64), 'real'), sharer: 'alice' },
      { track: song('e'.repeat(40), 'D'.repeat(64), 'odd'), sharer: 'mallory' },
    ]);
    expect(r.tracks.map((t) => t.title)).toEqual(['real', 'odd']);
  });
});
