import type { Profile } from './profile';

export interface ArtistTaste {
  name: string;
  /** The decayed score (what ranking uses). */
  score: number;
  /** How many counted plays, as a plain number a person understands. */
  plays: number;
  likes: number;
}

/**
 * What the device has learned, in words a person can check: the artists it leans towards, most liked first. Only
 * artists with a positive score are listed (a skipped artist is not "something you like"), and ties are broken by
 * name so the list never jumps around.
 */
export function topArtists(p: Profile, limit = 5): ArtistTaste[] {
  return [...p.artists.entries()]
    .filter(([, score]) => score > 0)
    .map(([key, score]) => ({
      name: p.artistNames.get(key) ?? key,
      score,
      plays: p.artistPlays.get(key) ?? 0,
      likes: p.artistLikes.get(key) ?? 0,
    }))
    .sort((a, b) => b.score - a.score || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .slice(0, Math.max(0, limit));
}
