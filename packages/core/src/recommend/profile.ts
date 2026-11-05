import { recencyWeight } from './decay';
import { albumKey, normKey } from './keys';
import type { Signal, SignalKind } from './types';

/**
 * How much each kind of signal says about taste. A like is worth three plays; a skip is a mild "no"; "Not interested"
 * is a strong one for that song (and only that song). Weights are multiplied by the signal's recency, so old habits fade.
 */
export const SIGNAL_WEIGHT: Record<SignalKind, number> = {
  play: 1,
  like: 3,
  skip: -0.8,
  hide: -5,
};

/** What the device has learned about one person's taste. Plain maps: easy to test, easy to show on the Stats page. */
export interface Profile {
  /** Decayed score per artist (normalised name). Can be negative. */
  artists: Map<string, number>;
  /** The artist's name as it was last written ("Daft Punk"), for showing the person what was learned. */
  artistNames: Map<string, string>;
  /** Decayed score per album (artist + album). */
  albums: Map<string, number>;
  /** Decayed score per song (infohash). A hidden or often-skipped song ends up negative. */
  songs: Map<string, number>;
  /** Raw counts (not decayed), used to word the "why this" line honestly. */
  artistPlays: Map<string, number>;
  artistLikes: Map<string, number>;
  /** The most recent counted play of each song, in ms. */
  lastPlayed: Map<string, number>;
  /** Songs the person marked "Not interested". */
  hidden: Set<string>;
  /** How many signals were used. 0 means a brand-new listener: nothing personal to recommend yet. */
  signalCount: number;
}

const bump = (m: Map<string, number>, key: string, by: number) => {
  if (key) m.set(key, (m.get(key) ?? 0) + by);
};

export function buildProfile(signals: readonly Signal[], now: number): Profile {
  const p: Profile = {
    artists: new Map(),
    artistNames: new Map(),
    albums: new Map(),
    songs: new Map(),
    artistPlays: new Map(),
    artistLikes: new Map(),
    lastPlayed: new Map(),
    hidden: new Set(),
    signalCount: 0,
  };
  for (const s of signals) {
    if (!s.infohash || !Number.isFinite(s.at)) continue; // a damaged row says nothing
    p.signalCount++;
    const w = SIGNAL_WEIGHT[s.kind] * recencyWeight(now - s.at);
    if (s.kind === 'hide') {
      // "Not interested" is about this song only: it must not turn a liked artist into a disliked one.
      p.hidden.add(s.infohash);
      bump(p.songs, s.infohash, w);
      continue;
    }
    const artist = normKey(s.artist);
    if (artist) p.artistNames.set(artist, s.artist.trim());
    bump(p.artists, artist, w);
    bump(p.albums, albumKey(s.artist, s.album), w);
    bump(p.songs, s.infohash, w);
    if (s.kind === 'play') {
      bump(p.artistPlays, artist, 1);
      p.lastPlayed.set(s.infohash, Math.max(p.lastPlayed.get(s.infohash) ?? 0, s.at));
    }
    if (s.kind === 'like') bump(p.artistLikes, artist, 1);
  }
  return p;
}
