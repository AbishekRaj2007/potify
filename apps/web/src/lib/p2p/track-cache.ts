'use client';
import {
  formatMime,
  type CacheManager,
  type CatalogTrack,
  type Pool,
  type TrackCache,
} from '@swarmplay/core';
import { captureCoverFromBytes } from '../music/cover-capture';
import { blobName } from './cache-storage';
import { getBlobStore } from './blob-store';
import { idbPut } from './idb';
import { withAudioType } from './typed-blob';

/**
 * The only code path that puts audio bytes into OPFS/IndexedDB, and it always asks CacheManager first
 * (CLAUDE.md rule 4): reserve (which evicts as needed and enforces usage <= cap) -> write -> markComplete.
 * If anything fails midway the reservation is removed, so we never keep a phantom entry.
 */
export class BrowserTrackCache implements TrackCache {
  constructor(private readonly cm: CacheManager) {}

  /** Returns a playable blob: URL for a complete cached track, or null. */
  async open(infohash: string) {
    if (!this.cm.has(infohash)) return null;
    const stored = await (await getBlobStore()).read(blobName(infohash));
    if (!stored) {
      await this.cm.remove(infohash); // index said yes, bytes said no: heal the index
      return null;
    }
    const blob = await withAudioType(stored);
    const src = URL.createObjectURL(blob);
    return { src, sizeBytes: blob.size, dispose: () => URL.revokeObjectURL(src) };
  }

  async store(
    track: CatalogTrack,
    data: Uint8Array,
    opts?: { pool?: Pool },
  ): Promise<'cached' | 'skipped'> {
    // The bytes are verified at this point, so the picture inside them can be kept even if the audio itself is not cached.
    captureCoverFromBytes(data, track.sha256);
    const pool = opts?.pool ?? 'hot';
    const reserved = await this.cm.reserve(track.infohash, data.length, pool);
    if (!reserved.ok) return 'skipped'; // everything evictable is gone and it still doesn't fit: stream without caching
    try {
      await (await getBlobStore()).write(blobName(track.infohash), data, formatMime(track.format));
      await idbPut('local_meta', track.infohash, track); // so pinned tracks list + play with no network
      const done = await this.cm.markComplete(track.infohash, data.length);
      if (!done.ok) throw new Error('cache entry vanished');
      if (pool === 'pinned') void navigator.storage?.persist?.(); // explained in the UI; best effort
      return 'cached';
    } catch (e) {
      console.warn(
        '[cache] write failed, dropping reservation:',
        e instanceof Error ? e.message : e,
      );
      await this.cm.remove(track.infohash);
      return 'skipped';
    }
  }
}
