'use client';
import type { CacheStorage, CatalogTrack, LocalTrack } from '@swarmplay/core';
import { getBlobStore } from './blob-store';
import { deleteCover } from '../music/covers';
import { idbAll, idbDelete, idbGet, idbPut } from './idb';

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
    // The cover goes with the song, unless the Publish tool still holds that same audio file.
    const meta = await idbGet<CatalogTrack>('local_meta', infohash).catch(() => undefined);
    await (await getBlobStore()).remove(blobName(infohash));
    await idbDelete('local_tracks', infohash);
    await idbDelete('local_meta', infohash);
    if (meta && !(await idbGet('publisher_files', meta.sha256).catch(() => undefined)))
      await deleteCover(meta.sha256).catch(() => undefined); // a leftover picture must never block removing a song
    this.onRemoved?.(infohash);
  }
}

export const blobName = (infohash: string) => `${infohash}.m4a`;
