import type { CatalogTrack } from '@swarmplay/core';
import { httpsSources } from './source';
import { useNearby } from '../state/nearby-store';
import { localPathOf, useOffline } from '../state/offline-store';
import { useToast } from '../state/toast-store';
import { usePlayer } from './player-store';

/**
 * Play a song from a list (the rest of the list becomes the queue). Fetch order, as on the web: this phone's saved
 * copy, then the hosted web seed, then a nearby peer. A peer-only song is fetched whole over WebRTC, checked against
 * its SHA-256 and saved through CacheManager before it plays (src/nearby/fetch-song.ts).
 */
export async function playSong(list: readonly CatalogTrack[], t: CatalogTrack): Promise<void> {
  const toast = useToast.getState().show;
  const hosted = (x: CatalogTrack) => httpsSources(x).length > 0;
  const saved = () => useOffline.getState().saved;

  if (!saved()[t.infohash] && !hosted(t)) {
    const nearby = useNearby.getState();
    if (nearby.status !== 'on' || !nearby.ids[t.infohash]) {
      toast('This song is not available right now: nobody nearby is sharing it.', 'error');
      return;
    }
    toast(`Getting "${t.title}" from a nearby device…`);
    const { fetchFromPeer } = await import('../nearby/fetch-song');
    const r = await fetchFromPeer(t);
    if (!r.ok) {
      toast(r.message, 'error');
      return;
    }
  }
  // Queue only songs that can start without waiting on a peer; the tapped one is now saved or hosted.
  const ready = list.filter((x) => x.infohash === t.infohash || saved()[x.infohash] || hosted(x));
  usePlayer.getState().playFrom(ready, t.infohash, localPathOf);
}
