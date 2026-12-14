import type { BytesByPath } from '../peer-locality';
import type { BytesByHost, BytesBySource, CatalogTrack, Pool } from '../types';

/** The shapes the TrackFetcher works with: transports, sessions, the cache it reads and fills, and its reports. */

/** Something an <audio> element can play now, plus a way to get the whole verified file later. */
export interface TrackSession {
  /** URL to give the <audio> element (final once `ready` resolves: HTTP picks the first source that answers). */
  readonly src: string;
  /** Resolves when enough data exists to start playing (rejects if the session can't start). */
  readonly ready: Promise<void>;
  /** Live per-source byte counters (peers / webseed). */
  bytes(): BytesBySource;
  /** Web-seed bytes split by host origin, when the transport can tell which host sent them. */
  webBytes?(): BytesByHost;
  /** Peer bytes split by connection path (LAN / direct / relay), when the transport measures it. */
  peerPathBytes?(): BytesByPath;
  /** Resolves with the whole file once downloaded (and rejects if the session fails). */
  readonly completed: Promise<Uint8Array>;
  /** Which web source served the `completed` bytes, when one URL did (HTTP only); lets a bad mirror be skipped. */
  origin?(): string | null;
  destroy(): void;
}

export interface SessionOptions {
  signal: AbortSignal;
  /** Web sources not to use (they served bytes that failed verification). */
  exclude?: ReadonlySet<string>;
}

export interface Transport {
  open(track: CatalogTrack, opts: SessionOptions): Promise<TrackSession>;
  /** Warm up the first pieces of a track that is queued next. Best effort. */
  prefetch?(track: CatalogTrack, opts: SessionOptions): Promise<void>;
}

export interface CachedTrack {
  src: string;
  sizeBytes: number;
  dispose(): void;
}

/** Cache edge. `store` must go through CacheManager (CLAUDE.md rule 4). */
export interface TrackCache {
  open(infohash: string): Promise<CachedTrack | null>;
  store(
    track: CatalogTrack,
    data: Uint8Array,
    opts?: { pool?: Pool },
  ): Promise<'cached' | 'skipped'>;
}

export interface FetchReport {
  trackId: string;
  infohash: string;
  sourceMix: BytesBySource;
  /** The `webseed` part of sourceMix split by host origin (primary vs mirrors); may sum to less if unknown. */
  webSources?: BytesByHost;
  /** The `peers` part of sourceMix by connection path; may sum to less when a path was not measured. */
  peerPaths?: BytesByPath;
  /** ms from fetch start to first audible output (call handle.markFirstAudio()), else to ready. */
  ttfaMs: number | null;
  verified: boolean;
  cached: 'cached' | 'skipped' | 'already' | 'no';
  /** Integrity failures that triggered a retry from the web seed. */
  integrityRetries: number;
  transport: 'cache' | 'rtc' | 'swarm' | 'http';
}

export interface TrackFetcherDeps {
  cache: TrackCache;
  swarm?: Transport;
  /**
   * Peers found without BitTorrent trackers (for networks that block them). Tried BEFORE the swarm when the
   * track has no web seed (nothing else could serve it) or when `preferRtc()` says torrents are blocked here.
   */
  rtc?: Transport;
  preferRtc?: () => boolean;
  http?: Transport;
  isBlocked: (sha256: string) => boolean;
  /** SHA-256 hex of bytes; injected so core stays platform-agnostic. */
  sha256: (data: Uint8Array) => Promise<string>;
  onReport?: (r: FetchReport) => void;
  now?: () => number;
  /** How long the swarm may take to become playable before falling back to HTTP. */
  swarmReadyTimeoutMs?: number;
  /** Max overall time to complete a download in the background. */
  completeTimeoutMs?: number;
}

export interface FetchOptions {
  signal?: AbortSignal;
  /** Pool to cache into once verified (`pinned` for "save offline"; default `hot`). */
  pool?: Pool;
}

export interface FetchHandle {
  readonly src: string;
  readonly transport: 'cache' | 'rtc' | 'swarm' | 'http';
  /** Call when the <audio> element actually starts producing sound (time-to-first-audio). */
  markFirstAudio(): void;
  /**
   * Call when a song fetched AHEAD of time (gapless preroll) is actually asked for: time-to-first-audio then counts
   * from now, not from when the early fetch began, so waiting for the previous song to end is not reported as delay.
   */
  markRequested(): void;
  /** Resolves after full download + SHA-256 verification + caching (or rejects with a typed error). */
  readonly done: Promise<FetchReport>;
  /** Stop everything (track skipped, tab closing...). */
  cancel(): void;
}
