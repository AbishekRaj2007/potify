import { normKey } from './keys';
import type { Candidate } from './types';

/**
 * A shelf of ten songs by the one artist you play most is not a recommendation, it is your library. Walks the list in
 * order (best first) and keeps at most `maxPerArtist` songs per artist, up to `limit` in all. Order is preserved, and
 * songs with no artist name are never grouped together (nothing says they are by the same person).
 */
export function diversify<T extends Candidate>(
  ranked: readonly T[],
  { maxPerArtist, limit }: { maxPerArtist: number; limit: number },
): T[] {
  const taken = new Map<string, number>();
  const out: T[] = [];
  for (const item of ranked) {
    if (out.length >= limit) break;
    const artist = normKey(item.artist);
    if (artist) {
      const n = taken.get(artist) ?? 0;
      if (n >= maxPerArtist) continue;
      taken.set(artist, n + 1);
    }
    out.push(item);
  }
  return out;
}
