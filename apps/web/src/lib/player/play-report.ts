'use client';
import {
  recommend,
  type CatalogTrack,
  type FetchHandle,
  type PlayCounterState,
} from '@swarmplay/core';
import { getServices } from '../p2p/services';
import { logFeedback } from '../taste/feedback';
import { logPlay } from './play-log';

/**
 * What the player tells the rest of the app about listening: a counted play (stats log + cache eviction frequency)
 * and a skip (a small "not this one" for the recommender). Kept apart from PlayerService so playback control and
 * accounting can be read and changed separately.
 */

/** How long to wait for the fetch to finish so the play can record where its bytes came from. */
const REPORT_WAIT_MS = 20_000;

/** ~30 s of real audio happened: count the play. */
export async function reportPlay(
  track: CatalogTrack,
  handle: FetchHandle,
  quality: { ttfaMs: number | null; rebuffers: number },
): Promise<void> {
  const report = await Promise.race([
    handle.done.catch(() => null),
    new Promise<null>((r) => setTimeout(() => r(null), REPORT_WAIT_MS)),
  ]);
  await logPlay({
    at: Date.now(),
    infohash: track.infohash,
    title: track.title,
    artist: track.artist,
    album: track.album,
    sourceMix: report?.sourceMix ?? { cache: 0, peers: 0, webseed: 0 },
    ...(report?.webSources ? { webSources: report.webSources } : {}),
    ...(report?.peerPaths ? { peerPaths: report.peerPaths } : {}),
    ttfaMs: quality.ttfaMs,
    rebuffers: quality.rebuffers,
  });
  const svc = await getServices();
  await svc.cache.recordPlay(track.infohash);
}

/**
 * The person is leaving `track` by their own choice. If they had really started it but left before it counted as a
 * play, log a skip. Returns the counter to keep: marked as noted, so several actions in a row log one skip.
 * Songs that ended by themselves never come through here.
 */
export function noteSkip(track: CatalogTrack | null, c: PlayCounterState): PlayCounterState {
  if (!track || c.trackKey !== track.id || c.counted) return c;
  if (!recommend.isSkip({ listenedMs: c.accumulatedMs, durationS: track.durationS })) return c;
  void logFeedback({
    kind: 'skip',
    at: Date.now(),
    infohash: track.infohash,
    artist: track.artist,
    album: track.album,
  });
  return { ...c, trackKey: null };
}
