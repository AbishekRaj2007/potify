'use client';
/**
 * Tiny promise wrapper over IndexedDB (no library: CLAUDE.md prefers the platform).
 * Stores:
 *   local_tracks : LocalTrack by infohash   (the cache index, owned by CacheManager)
 *   local_meta   : CatalogTrack by infohash (so pinned tracks list + play with no network)
 *   torrents     : .torrent bytes by infohash (needed to re-seed from cache after a reload)
 *   settings     : key/value
 *   channels     : subscribed catalog channels with their last verified signed manifest
 *   wishlist     : songs the user asked for that no peer had yet
 *   publisher / publisher_files : the in-app Publish tool's key, settings, song list and audio files
 *   local_library: metadata of the music folder the user added + its folder handle (private, never shared)
 *   play_log     : local play history (counted plays) used by the stats page
 *   covers       : 256px cover thumbnails (JPEG bytes) read from the songs' own tags, keyed by the cover seed
 *   likes        : songs the person hearted (a snapshot of the song, by infohash), kept on this device only
 *   feedback     : "skipped" and "not interested" events for the recommender (auto-increment), this device only
 *   blobs        : audio bytes, ONLY used when OPFS is unavailable (see blob-store.ts)
 */
const DB_NAME = 'swarmplay';
// v5: creates `play_log` (it was missing in v3/v4) and drops the legacy `outbox`. v6: adds `covers`. v7: adds `likes` and
// `feedback` (the recommender's signals). Bump again for every schema change.
const DB_VERSION = 7;
const STORES = [
  'local_tracks',
  'local_meta',
  'torrents',
  'settings',
  'blobs',
  'channels',
  'wishlist',
  'publisher',
  'publisher_files',
  'local_library',
  'covers',
  'likes',
] as const;
export type StoreName = (typeof STORES)[number] | 'play_log' | 'feedback';

let dbPromise: Promise<IDBDatabase> | null = null;

export function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const s of STORES) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s);
      for (const s of ['play_log', 'feedback'])
        if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { autoIncrement: true });
      if (db.objectStoreNames.contains('outbox')) db.deleteObjectStore('outbox'); // legacy
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB unavailable'));
  });
  return dbPromise;
}

/** For tests: forget the cached connection. */
export const resetDbForTests = () => {
  dbPromise = null;
};

function run<T>(
  store: StoreName,
  mode: IDBTransactionMode,
  fn: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(store, mode);
        const req = fn(tx.objectStore(store));
        tx.oncomplete = () => resolve(req.result);
        const why = () =>
          tx.error ? `${tx.error.name}: ${tx.error.message}` : 'the browser gave no reason';
        tx.onerror = () => reject(new Error(`Your browser could not save data (${why()}).`));
        tx.onabort = () => reject(new Error(`Your browser cancelled saving data (${why()}).`));
      }),
  );
}

export const idbGet = <T>(store: StoreName, key: IDBValidKey) =>
  run<T | undefined>(store, 'readonly', (s) => s.get(key));
export const idbPut = (store: StoreName, key: IDBValidKey, value: unknown) =>
  run(store, 'readwrite', (s) => s.put(value, key));
export const idbDelete = (store: StoreName, key: IDBValidKey) =>
  run(store, 'readwrite', (s) => s.delete(key));
export const idbClear = (store: StoreName) => run(store, 'readwrite', (s) => s.clear());
export const idbAll = <T>(store: StoreName) => run<T[]>(store, 'readonly', (s) => s.getAll());
export const idbKeys = (store: StoreName) =>
  run<IDBValidKey[]>(store, 'readonly', (s) => s.getAllKeys());
export const idbAdd = (store: StoreName, value: unknown) =>
  run(store, 'readwrite', (s) => s.add(value));
