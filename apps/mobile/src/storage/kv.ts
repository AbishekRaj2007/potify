import { createAsyncStorage } from '@react-native-async-storage/async-storage';
import type { SnapshotStore } from '../catalog/load-channel';

/**
 * Small key-value storage on the phone (the web app uses IndexedDB for the same job). It holds the last verified
 * catalog and settings. Audio never goes here: songs are files, managed by the cache (src/cache).
 */
export const kv = createAsyncStorage('swarmplay');

/** The saved copy of one channel's signed catalog, re-verified every time it is read. */
export const snapshotStore = (publicKey: string): SnapshotStore => ({
  read: () => kv.getItem(`catalog:${publicKey}`),
  write: (json) => kv.setItem(`catalog:${publicKey}`, json),
});
