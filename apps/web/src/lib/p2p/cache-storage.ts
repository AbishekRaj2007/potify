'use client';
import type { CacheStorage, LocalTrack } from '@swarmplay/core';
import { getBlobStore } from './blob-store';
import { idbAll, idbDelete, idbPut } from './idb';

/** CacheManager's storage edge: index rows in IndexedDB; `remove` also deletes the bytes. */
export class BrowserCacheStorage implements CacheStorage {
  constructor(private readonly onRemoved?: (infohash: string) => void) {}

  loadIndex(): Promise<LocalTrack[]> {
    return idbAll<LocalTrack>('local_tracks');
  }
  save(track: LocalTrack): Promise<void> {
    return idbPut('local_tracks', track.infohash, track).then(() => undefined);
  }
  async remove(infohash: string): Promise<void> {
    await (await getBlobStore()).remove(blobName(infohash));
    await idbDelete('local_tracks', infohash);
    await idbDelete('local_meta', infohash);
    this.onRemoved?.(infohash);
  }
}

export const blobName = (infohash: string) => `${infohash}.m4a`;
