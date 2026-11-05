import type { CatalogTrack } from '@swarmplay/core';

/** Where a suggested song comes from, so the page can label it honestly (public songs are unverified). */
export type Origin = 'mine' | 'catalog' | 'nearby' | 'public';

/** A song the recommender may suggest: the song itself plus what the recommender needs to know about it. */
export type Pooled = CatalogTrack & {
  sharers: number;
  onDevice: boolean;
  origin: Origin;
};

interface PoolInput {
  mine: readonly CatalogTrack[];
  catalog: readonly CatalogTrack[];
  nearby: readonly CatalogTrack[];
  publicTracks: readonly CatalogTrack[];
  /** infohash -> how many people share it (from the catalog). */
  sharers: Readonly<Record<string, number>>;
  /** Songs saved or cached on this device, complete. */
  onDevice: ReadonlySet<string>;
}

/**
 * Everything that could be suggested, once each. The first source to list a song supplies it: your own folder first
 * (it is yours and plays at once), then the subscribed catalog, then nearby, then the public swarm.
 */
export function buildPool(i: PoolInput): Pooled[] {
  const seen = new Set<string>();
  const out: Pooled[] = [];
  const add = (list: readonly CatalogTrack[], origin: Origin) => {
    for (const t of list) {
      if (seen.has(t.infohash)) continue;
      seen.add(t.infohash);
      out.push({
        ...t,
        origin,
        sharers: i.sharers[t.infohash] ?? 0,
        onDevice: origin === 'mine' || i.onDevice.has(t.infohash),
      });
    }
  };
  add(i.mine, 'mine');
  add(i.catalog, 'catalog');
  add(i.nearby, 'nearby');
  add(i.publicTracks, 'public');
  return out;
}
