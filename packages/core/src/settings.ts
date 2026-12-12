import { MAX_CROSSFADE_S } from './crossfade';
import type { Pool } from './types';

const MB = 1024 * 1024;
const GB = 1024 * MB;

export interface Settings {
  /** Total local cache cap in bytes (user-configurable, >= 100 MB). */
  maxCacheBytes: number;
  /** Size of the `donated` pool, in bytes. 0 disables donating. */
  donateBytes: number;
  /** "Help the network": allow serving chunks to other peers. */
  helpNetwork: boolean;
  /** Monthly upload cap in bytes. */
  monthlyUploadCapBytes: number;
  /** Max upload rate in bytes/second. */
  maxUploadBytesPerSec: number;
  evictionPolicy: 'lru' | 'scored';
  /**
   * Warm up the song this person usually plays next, learned on this device from their own plays
   * (`predict/next-song.ts`). Only on unmetered, fast connections, and only the first pieces of the song.
   */
  predictivePrefetch: boolean;
  /** Turn loud songs down to a common level, using the loudness signed into the catalog (`loudness.ts`). */
  normalizeVolume: boolean;
  /** Seconds the next song overlaps the end of the current one (0 = off, up to MAX_CROSSFADE_S). */
  crossfadeS: number;
  /** Load the next song shortly before this one ends so it starts with no gap (`gapless.ts`). */
  gapless: boolean;
}

export const MIN_CACHE_BYTES = 100 * MB;

export const DEFAULT_SETTINGS: Settings = {
  maxCacheBytes: 500 * MB,
  donateBytes: 0,
  helpNetwork: true,
  monthlyUploadCapBytes: 5 * GB,
  maxUploadBytesPerSec: 1 * MB,
  evictionPolicy: 'scored',
  predictivePrefetch: true,
  normalizeVolume: true,
  crossfadeS: 0,
  gapless: true,
};

const num = (v: unknown, fallback: number, min: number, max: number): number =>
  typeof v === 'number' && Number.isFinite(v)
    ? Math.min(max, Math.max(min, Math.floor(v)))
    : fallback;

const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback);

/** Validate untrusted/persisted settings: unknown keys are dropped, bad values fall back to defaults. */
export function parseSettings(raw: unknown, defaults: Settings = DEFAULT_SETTINGS): Settings {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const maxCacheBytes = num(r.maxCacheBytes, defaults.maxCacheBytes, MIN_CACHE_BYTES, 100 * GB);
  return {
    maxCacheBytes,
    // The donated pool lives inside the total cap, so it can never exceed it.
    donateBytes: num(r.donateBytes, defaults.donateBytes, 0, maxCacheBytes),
    helpNetwork: typeof r.helpNetwork === 'boolean' ? r.helpNetwork : defaults.helpNetwork,
    monthlyUploadCapBytes: num(
      r.monthlyUploadCapBytes,
      defaults.monthlyUploadCapBytes,
      0,
      1024 * GB,
    ),
    maxUploadBytesPerSec: num(
      r.maxUploadBytesPerSec,
      defaults.maxUploadBytesPerSec,
      16 * 1024,
      1024 * MB,
    ),
    evictionPolicy:
      r.evictionPolicy === 'lru' || r.evictionPolicy === 'scored'
        ? r.evictionPolicy
        : defaults.evictionPolicy,
    predictivePrefetch: bool(r.predictivePrefetch, defaults.predictivePrefetch),
    normalizeVolume: bool(r.normalizeVolume, defaults.normalizeVolume),
    crossfadeS: num(r.crossfadeS, defaults.crossfadeS, 0, MAX_CROSSFADE_S),
    gapless: bool(r.gapless, defaults.gapless),
  };
}

/**
 * Effective cap = min(userCap, 0.5 * browser quota). When the browser can't tell us the quota
 * we trust the user's value.
 */
export function effectiveCap(userCap: number, quotaBytes?: number | null): number {
  if (quotaBytes == null || !Number.isFinite(quotaBytes) || quotaBytes <= 0) return userCap;
  return Math.max(0, Math.min(userCap, Math.floor(quotaBytes * 0.5)));
}

export const poolOrder: readonly Pool[] = ['pinned', 'hot', 'donated'];
