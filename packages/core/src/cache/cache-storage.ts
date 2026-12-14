import type { LocalTrack } from '../types';

/**
 * Storage edge. In the browser this is IndexedDB (index) + OPFS (bytes); in tests it is in-memory.
 * `remove` must delete BOTH the index row and the bytes (evict at track granularity).
 */
export interface CacheStorage {
  loadIndex(): Promise<LocalTrack[]>;
  save(track: LocalTrack): Promise<void>;
  remove(infohash: string): Promise<void>;
}

export class MemoryCacheStorage implements CacheStorage {
  readonly rows = new Map<string, LocalTrack>();
  async loadIndex() {
    return [...this.rows.values()].map((r) => ({ ...r }));
  }
  async save(track: LocalTrack) {
    this.rows.set(track.infohash, { ...track });
  }
  async remove(infohash: string) {
    this.rows.delete(infohash);
  }
}
