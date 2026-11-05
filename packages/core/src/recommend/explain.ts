import { normKey } from './keys';
import type { Profile } from './profile';
import type { Candidate } from './types';

/**
 * The one honest line shown under a suggestion: what in YOUR history (or the swarm) made it appear. It only states facts
 * the profile really holds, with the real counts, and says nothing when there is no reason worth giving.
 */
export function reasonFor(c: Candidate, p: Profile): string {
  const artist = normKey(c.artist);
  if (artist) {
    if ((p.artistLikes.get(artist) ?? 0) > 0) return `You liked a song by ${c.artist}`;
    const plays = p.artistPlays.get(artist) ?? 0;
    if (plays >= 2) return `You've played ${c.artist} ${plays} times`;
    if (plays === 1) return `You played a song by ${c.artist}`;
  }
  if ((c.sharers ?? 0) >= 2) return `Shared by ${c.sharers} people`;
  if (c.onDevice) return 'On this device';
  return '';
}
