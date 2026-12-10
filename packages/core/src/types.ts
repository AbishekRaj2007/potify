/** Shared domain types. Domain terms follow CLAUDE.md (infohash, sha256, pools, replica). */

export type Pool = 'pinned' | 'hot' | 'donated';
export type TrackStatus = 'pending' | 'active' | 'blocked';
/**
 * The file is shared exactly as the publisher added it whenever every browser can play it (aac in m4a, mp3, flac);
 * anything else (ALAC, WAV, Ogg, WebM) is converted to flac, which is lossless, so quality is never reduced.
 */
export type AudioFormat = 'opus' | 'aac' | 'mp3' | 'flac';

/** A catalog entry, as listed in a verified channel manifest. */
export interface CatalogTrack {
  id: string;
  title: string;
  artist: string;
  album?: string | null;
  durationS: number;
  /** Swarm identity (BitTorrent v1 infohash, 40 hex chars). */
  infohash: string;
  /** SHA-256 of the whole file (64 hex chars): dedupe, ban list and post-download verification. */
  sha256: string;
  sizeBytes: number;
  format: AudioFormat;
  bitrateKbps: number;
  license: string;
  licenseUrl?: string | null;
  sourceUrl?: string | null;
  coverUrl?: string | null;
  /** HTTP(S) URL of the file (R2 or dev static dir); the BEP-19 web seed. Null until backed up. */
  webSeedUrl?: string | null;
  /**
   * Extra addresses serving the SAME bytes as `webSeedUrl` (mirrors), tried in order when the primary fails.
   * Never trusted: every download is still checked against `sha256`. Use `webSeedUrls(track)` to read the list.
   */
  mirrors?: string[];
  /** URL of the .torrent file so a first peer can start without needing other peers for metadata. */
  torrentUrl?: string | null;
  /** Integrated loudness in LUFS, from the signed catalog (see `loudness.ts`). Missing = not measured. */
  loudnessLufs?: number;
  uploaderId?: string | null;
  status: TrackStatus;
  playCount?: number;
}

export interface LocalTrack {
  infohash: string;
  sizeBytes: number;
  complete: boolean;
  pool: Pool;
  lastPlayedAt: number;
  playCount: number;
  addedAt: number;
  /** Last known swarm size, used for the rarity term of the eviction score. */
  seederCountHint?: number;
}

export type FetchSource = 'cache' | 'peers' | 'webseed';
export type BytesBySource = Record<FetchSource, number>;

export const emptyBytesBySource = (): BytesBySource => ({ cache: 0, peers: 0, webseed: 0 });
/** Web-seed bytes split by host origin (primary vs each mirror), for "played from" stats. */
export type BytesByHost = Record<string, number>;

/** Add `add` into `into` (mutates and returns `into`). */
export function addBytesByHost(
  into: BytesByHost,
  add: Readonly<BytesByHost> | undefined,
): BytesByHost {
  for (const [host, n] of Object.entries(add ?? {})) into[host] = (into[host] ?? 0) + n;
  return into;
}

export type PresenceState = 'offline' | 'idle' | 'playing' | 'seeding';

export const HEARTBEAT_INTERVAL_MS = 30_000;
export const OFFLINE_AFTER_MS = 90_000;
export const MIN_COUNTED_PLAY_MS = 30_000;
export const MAX_UPLOAD_BYTES = 30 * 1024 * 1024;
export const INCOMPLETE_PURGE_MS = 24 * 60 * 60 * 1000;
