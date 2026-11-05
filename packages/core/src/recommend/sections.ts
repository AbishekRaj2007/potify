import { diversify } from './diversify';
import { reasonFor } from './explain';
import { albumKey, normKey } from './keys';
import type { Profile } from './profile';
import { rank } from './score';
import type { Candidate } from './types';

export type SectionId =
  'jump-back-in' | 'because-you-played' | 'more-from-artists' | 'popular-in-swarm';

export interface Suggestion<T extends Candidate> {
  item: T;
  /** The honest "why this" line; empty when there is nothing worth saying. */
  reason: string;
}

export interface Section<T extends Candidate> {
  id: SectionId;
  title: string;
  items: Suggestion<T>[];
}

/** A shelf of one song looks broken, so a section needs at least this many to be shown. */
export const MIN_SECTION_ITEMS = 2;
export const LIMITS = { jumpBackIn: 8, because: 8, moreFromArtists: 12, popular: 12, perArtist: 2 };

/**
 * Builds the Home shelves from the songs on offer and what the profile knows. A song appears in at most one shelf
 * (the first that wants it), songs marked "Not interested" appear in none, and a brand-new listener only gets the
 * swarm's popular songs: with no history there is nothing personal to say yet, and pretending otherwise would be noise.
 */
export function buildSections<T extends Candidate>(
  candidates: readonly T[],
  p: Profile,
  now: number,
): Section<T>[] {
  const seen = new Set<string>();
  const pool = candidates.filter((c) => {
    if (seen.has(c.infohash) || p.hidden.has(c.infohash)) return false;
    seen.add(c.infohash);
    return true;
  });
  const used = new Set<string>();
  const take = (items: T[]): Suggestion<T>[] => {
    for (const i of items) used.add(i.infohash);
    return items.map((item) => ({ item, reason: reasonFor(item, p) }));
  };
  const out: Section<T>[] = [];
  const add = (id: SectionId, title: string, items: T[]) => {
    if (items.length >= MIN_SECTION_ITEMS) out.push({ id, title, items: take(items) });
  };

  if (p.signalCount > 0) {
    const recent = pool
      .filter((c) => p.lastPlayed.has(c.infohash))
      .sort(
        (a, b) =>
          (p.lastPlayed.get(b.infohash) ?? 0) - (p.lastPlayed.get(a.infohash) ?? 0) ||
          (a.infohash < b.infohash ? -1 : 1),
      );
    add('jump-back-in', 'Jump back in', recent.slice(0, LIMITS.jumpBackIn));

    // "Because you played X": the latest song you played, and what sits next to it (same artist or album).
    const seed = recent[0];
    if (seed) {
      const artist = normKey(seed.artist);
      const album = albumKey(seed.artist, seed.album);
      const near = rank(
        pool.filter(
          (c) =>
            c.infohash !== seed.infohash &&
            !used.has(c.infohash) &&
            ((artist !== '' && normKey(c.artist) === artist) ||
              (album !== '' && albumKey(c.artist, c.album) === album)),
        ),
        p,
        now,
      ).map((r) => r.item);
      add('because-you-played', `Because you played ${seed.title}`, near.slice(0, LIMITS.because));
    }

    // Songs by artists you like that you have not just heard, kept varied.
    const liked = rank(
      pool.filter((c) => !used.has(c.infohash)),
      p,
      now,
    )
      .filter((r) => r.parts.taste > 0)
      .map((r) => r.item);
    add(
      'more-from-artists',
      'More from artists you play',
      diversify(liked, { maxPerArtist: LIMITS.perArtist, limit: LIMITS.moreFromArtists }),
    );
  }

  const popular = pool
    .filter((c) => !used.has(c.infohash) && (c.sharers ?? 0) >= 2)
    .sort((a, b) => (b.sharers ?? 0) - (a.sharers ?? 0) || (a.infohash < b.infohash ? -1 : 1))
    .slice(0, LIMITS.popular);
  add('popular-in-swarm', 'Popular in the swarm', popular);
  return out;
}
