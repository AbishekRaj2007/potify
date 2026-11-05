import { DAY_MS, recencyWeight } from './decay';
import { albumKey, normKey } from './keys';
import type { Profile } from './profile';
import type { Candidate } from './types';

/** How much each part of the taste counts. An artist you play says the most; the exact song the least. */
export const WEIGHTS = { artist: 1, album: 0.6, song: 0.5, fastStart: 0.5, repeat: 3 };

/** A song you just heard should not be the first suggestion: its penalty halves every 3 days. */
const REPEAT_HALF_LIFE_MS = 3 * DAY_MS;

export interface ScoreParts {
  /** Liked artists/albums/songs push up; skipped or hidden ones push down. */
  taste: number;
  /** A penalty for a song played recently. */
  repeat: number;
  /** A small boost for songs that start sooner: on this device, or shared by several people. */
  fastStart: number;
  total: number;
  /** "Not interested": never suggested at all. */
  excluded: boolean;
}

/**
 * Ratings pile up (twenty plays should not be twenty times one play), so each score is compressed with a signed log:
 * the first plays matter most, and a negative score stays negative.
 */
export const squash = (x: number): number => Math.sign(x) * Math.log1p(Math.abs(x));

export function scoreCandidate(c: Candidate, p: Profile, now: number): ScoreParts {
  const taste =
    WEIGHTS.artist * squash(p.artists.get(normKey(c.artist)) ?? 0) +
    WEIGHTS.album * squash(p.albums.get(albumKey(c.artist, c.album)) ?? 0) +
    WEIGHTS.song * squash(p.songs.get(c.infohash) ?? 0);

  const last = p.lastPlayed.get(c.infohash);
  const repeat =
    last === undefined ? 0 : WEIGHTS.repeat * recencyWeight(now - last, REPEAT_HALF_LIFE_MS);

  // Five sharers is "plenty": more than that adds nothing (it would only let popular songs crowd out your taste).
  const spread = Math.min(1, Math.log1p(Math.max(0, c.sharers ?? 0)) / Math.log(6));
  const fastStart = WEIGHTS.fastStart * ((c.onDevice ? 0.6 : 0) + 0.4 * spread);

  return {
    taste,
    repeat,
    fastStart,
    total: taste - repeat + fastStart,
    excluded: p.hidden.has(c.infohash),
  };
}

export interface Ranked<T extends Candidate> {
  item: T;
  parts: ScoreParts;
}

/**
 * Best first. Songs marked "Not interested" are dropped. Equal scores fall back to the infohash, so the same input
 * always gives the same order (no flicker between renders, and tests can rely on it).
 */
export function rank<T extends Candidate>(
  items: readonly T[],
  p: Profile,
  now: number,
): Ranked<T>[] {
  return items
    .map((item) => ({ item, parts: scoreCandidate(item, p, now) }))
    .filter((r) => !r.parts.excluded)
    .sort(
      (a, b) =>
        b.parts.total - a.parts.total ||
        (a.item.infohash < b.item.infohash ? -1 : a.item.infohash > b.item.infohash ? 1 : 0),
    );
}
