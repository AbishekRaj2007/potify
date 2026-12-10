'use client';
import { predict, type CatalogTrack } from '@swarmplay/core';
import { useCatalog } from '../catalog/store';
import { getServices } from '../p2p/services';
import { useSettings } from '../p2p/settings-store';
import { readPlayLog } from './play-log';

/**
 * Predictive prefetch: after the queue's next song has been warmed up, also warm up the song this person usually
 * plays after the current one (core `predict`), if the model is confident and the connection allows it.
 *
 * "Warm up" is the same as for the queue: the torrent's metadata and its first pieces, in memory. The song is only
 * written to the cache (through CacheManager) if it is actually played, so a wrong guess costs a little bandwidth and
 * no storage. Only songs from subscribed (signed) channels are ever guessed, never nearby or public-swarm songs.
 */

interface NetworkInformationLike {
  saveData?: boolean;
  type?: string;
  effectiveType?: string;
}

/** The browser's Network Information API (Chromium only); undefined elsewhere. */
export function readNetwork(): predict.NetworkInfo | undefined {
  const c = (navigator as Navigator & { connection?: NetworkInformationLike }).connection;
  if (!c) return undefined;
  return { saveData: c.saveData, type: c.type, effectiveType: c.effectiveType };
}

/** Returns the infohash that was warmed up, or null if nothing was worth it. Never throws. */
export async function prefetchGuess(
  current: CatalogTrack,
  queueNext: CatalogTrack | null,
  signal: AbortSignal,
): Promise<string | null> {
  try {
    const settings = await useSettings.getState().load();
    if (!settings.predictivePrefetch) return null;
    if (!predict.predictivePrefetchAllowed(readNetwork()).ok) return null;
    const plays = await readPlayLog();
    if (signal.aborted) return null;
    const model = predict.buildNextSongModel(
      plays.map((p) => ({ at: p.at, infohash: p.infohash })),
      { now: Date.now() },
    );
    const { tracks, blocked } = useCatalog.getState();
    const byHash = new Map(tracks.map((t) => [t.infohash, t]));
    const svc = await getServices();
    const pick = predict.choosePredictedPrefetch({
      model,
      current: current.infohash,
      queueNext: queueNext?.infohash ?? null,
      isCached: (h) => svc.cache.has(h),
      isAllowed: (h) => {
        const t = byHash.get(h);
        return Boolean(t) && !blocked.has(t?.sha256 ?? '') && !svc.isBlocked(t?.sha256 ?? '');
      },
    });
    const track = pick ? byHash.get(pick) : undefined;
    if (!track || signal.aborted) return null;
    await svc.fetcher.prefetch(track, signal);
    return track.infohash;
  } catch {
    return null; // best effort, like the queue's prefetch
  }
}
