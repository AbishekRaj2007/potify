/** One song as listed by one sharer (a channel's public key). */
export interface Listing<T extends { infohash: string; sha256: string }> {
  track: T;
  sharer: string;
}

export interface Collapsed<T> {
  tracks: T[];
  /** infohash -> how many different sharers list that song (the first one is the one you see). */
  sharers: Record<string, number>;
}

/**
 * Collapses the same song listed by several sharers into one row and counts the sharers.
 *
 * "Same song" means the same infohash. The app builds torrents from the file hash alone (name = sha256, fixed piece size),
 * so identical bytes always give the identical infohash and they merge. Two listings that claim the same sha256 under
 * DIFFERENT infohashes are deliberately NOT merged: nothing proves which swarm is the real one, and hiding one could hide
 * the only working copy. The download is verified against the sha256 anyway.
 *
 * Input order is priority order (subscribed channels, then nearby, then public): the first listing of a song supplies the
 * row you see. Blocked file hashes never get through, and a sharer listing the same song twice counts once.
 */
export function collapseListings<T extends { infohash: string; sha256: string }>(
  listings: Iterable<Listing<T>>,
  blocked: ReadonlySet<string> = new Set(),
): Collapsed<T> {
  const tracks: T[] = [];
  const who = new Map<string, Set<string>>();
  for (const { track, sharer } of listings) {
    if (blocked.has(track.sha256)) continue;
    let set = who.get(track.infohash);
    if (!set) {
      set = new Set();
      who.set(track.infohash, set);
      tracks.push(track);
    }
    set.add(sharer);
  }
  const sharers: Record<string, number> = {};
  for (const [infohash, set] of who) sharers[infohash] = set.size;
  return { tracks, sharers };
}
