import { useMemo } from 'react';
import type { CatalogTrack } from '@swarmplay/core';
import { httpsSources } from '../player/source';
import { useCatalog } from './catalog-store';
import { useNearby } from './nearby-store';
import { useOffline } from './offline-store';
import { useTaste } from './taste-store';

/**
 * Every song the phone knows about, in one place: the channel's catalog, songs shared on this network (Nearby),
 * and liked songs whose catalog is gone (kept as snapshots). The channel wins when the same song is in several.
 */
export function useAllTracks(): CatalogTrack[] {
  const channel = useCatalog((s) => s.tracks);
  const nearby = useNearby((s) => s.tracks);
  const likes = useTaste((s) => s.likes);
  return useMemo(() => {
    const byId = new Map<string, CatalogTrack>();
    for (const t of [...channel, ...nearby, ...Object.values(likes).map((l) => l.track)])
      if (!byId.has(t.infohash)) byId.set(t.infohash, t);
    return [...byId.values()];
  }, [channel, nearby, likes]);
}

export function useFindTrack(infohash: string): CatalogTrack | undefined {
  const all = useAllTracks();
  return useMemo(() => all.find((t) => t.infohash === infohash), [all, infohash]);
}

/**
 * Can this song play on this phone right now? Saved on the phone, hosted (https web seed), or shared by someone in
 * the Nearby lobby while it is joined.
 */
export function usePlayable(): (t: CatalogTrack) => boolean {
  const saved = useOffline((s) => s.saved);
  const lobbyOn = useNearby((s) => s.status === 'on');
  const nearbyIds = useNearby((s) => s.ids);
  return useMemo(
    () => (t: CatalogTrack) =>
      Boolean(saved[t.infohash]) ||
      httpsSources(t).length > 0 ||
      (lobbyOn && Boolean(nearbyIds[t.infohash])),
    [saved, lobbyOn, nearbyIds],
  );
}
