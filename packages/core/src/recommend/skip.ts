import { MIN_COUNTED_PLAY_MS } from '../types';

/** Under a second is a mis-tap or a track that never really started: it says nothing about taste. */
const MIN_LISTEN_MS = 1000;

/**
 * Was this a skip? The person moved on from a song they had really started, before it counted as a play. "Before it
 * counted" is the same 30 s rule as play counting, but a short song counts as skipped if they left before halfway, so
 * a 20 s jingle played to the end is not a skip and one abandoned at 5 s is. Unknown length falls back to the 30 s rule.
 */
export function isSkip({
  listenedMs,
  durationS,
}: {
  listenedMs: number;
  durationS: number;
}): boolean {
  if (!Number.isFinite(listenedMs) || listenedMs < MIN_LISTEN_MS) return false;
  const limit =
    Number.isFinite(durationS) && durationS > 0
      ? Math.min(MIN_COUNTED_PLAY_MS, (durationS * 1000) / 2)
      : MIN_COUNTED_PLAY_MS;
  return listenedMs < limit;
}
