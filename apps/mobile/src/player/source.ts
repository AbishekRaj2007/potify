import { formatMime, loudnessFactor, webSeedUrls, type CatalogTrack } from '@swarmplay/core';

/**
 * The song's hosted addresses the phone may use, primary first then mirrors (docs/multi-source.md). Only https:
 * the catalog already rejects non-http(s) URLs, and plain http is refused on top.
 */
export const httpsSources = (t: Pick<CatalogTrack, 'webSeedUrl' | 'mirrors'>): string[] =>
  webSeedUrls(t).filter((u) => u.startsWith('https://'));

/** What the native player is given for one song. `from` drives the "from your device / from the web seed" label. */
export interface PlayerTrack {
  id: string;
  /** File hash: seeds the cover gradient, so the player bar shows the same cover as the list. */
  sha256: string;
  url: string;
  title: string;
  artist: string;
  album?: string;
  duration?: number;
  contentType: string;
  from: 'cache' | 'http' | 'peer';
  /** Other https sources to switch to if `url` fails while streaming (mirrors). */
  alternates?: string[];
  /** Playback volume 0..1 that turns a loud song down to a common level (core `loudnessFactor`); 1 = as is. */
  volume: number;
}

/**
 * Fetch order (CLAUDE.md): cache first, then the web seed. Peers come later on the phone. A song with neither a
 * saved copy nor a hosted one cannot play here, so it returns null instead of a broken URL.
 * Only https web seeds are accepted (the catalog already rejects non-http(s) URLs; plain http is refused on top).
 */
export function toPlayerTrack(
  t: CatalogTrack,
  localPath: string | null,
  rank: (urls: string[]) => string[] = (u) => u,
  /** Settings "Even out volume"; off plays every song as it is. */
  evenVolume = true,
): PlayerTrack | null {
  const base = {
    id: t.infohash,
    sha256: t.sha256,
    title: t.title,
    artist: t.artist,
    ...(t.album ? { album: t.album } : {}),
    ...(t.durationS > 0 ? { duration: t.durationS } : {}),
    contentType: formatMime(t.format),
    // From the signed catalog's loudness; quiet or unmeasured songs play as they are, never boosted.
    volume: evenVolume ? loudnessFactor(t.loudnessLufs) : 1,
  };
  if (localPath) return { ...base, url: `file://${localPath}`, from: 'cache' };
  // Best source first for this phone (src/player/source-health.ts); the rest are the fallbacks, in that order.
  const [first, ...rest] = rank(httpsSources(t));
  if (first)
    return { ...base, url: first, from: 'http', ...(rest.length ? { alternates: rest } : {}) };
  return null;
}

/** Build a play queue: only songs that can actually play, keeping the tapped song as the start. */
export function buildQueue(
  tracks: readonly CatalogTrack[],
  startId: string,
  localPathOf: (t: CatalogTrack) => string | null,
  rank?: (urls: string[]) => string[],
  evenVolume = true,
): { queue: PlayerTrack[]; startIndex: number } {
  const queue: PlayerTrack[] = [];
  let startIndex = 0;
  for (const t of tracks) {
    const p = toPlayerTrack(t, localPathOf(t), rank, evenVolume);
    if (!p) continue;
    if (t.id === startId) startIndex = queue.length;
    queue.push(p);
  }
  return { queue, startIndex };
}
