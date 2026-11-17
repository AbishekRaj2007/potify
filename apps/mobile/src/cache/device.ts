import ReactNativeBlobUtil from 'react-native-blob-util';
import type { CacheStorage, LocalTrack } from '@swarmplay/core';
import { kv } from '../storage/kv';
import { base64ToBytes, bytesToBase64 } from '../util/base64';
import type { FileOps } from './offline';

/** Saved songs live in the app's private documents folder (removed with the app, invisible to other apps). */
export const AUDIO_DIR = `${ReactNativeBlobUtil.fs.dirs.DocumentDir}/audio`;

const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;

/** FileOps on the phone: downloads go straight to disk and are hashed natively (a 30 MB FLAC never enters JS). */
export const deviceFiles: FileOps = {
  async download(url, path, signal) {
    if (!(await ReactNativeBlobUtil.fs.exists(AUDIO_DIR)))
      await ReactNativeBlobUtil.fs.mkdir(AUDIO_DIR);
    const task = ReactNativeBlobUtil.config({ path, timeout: DOWNLOAD_TIMEOUT_MS }).fetch(
      'GET',
      url,
    );
    const onAbort = () => void task.cancel();
    signal?.addEventListener('abort', onAbort);
    try {
      const res = await task;
      const status = res.info().status;
      if (status < 200 || status >= 300) throw new Error(`HTTP ${status}`);
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  },
  async write(path, bytes) {
    if (!(await ReactNativeBlobUtil.fs.exists(AUDIO_DIR)))
      await ReactNativeBlobUtil.fs.mkdir(AUDIO_DIR);
    await ReactNativeBlobUtil.fs.writeFile(path, bytesToBase64(bytes), 'base64');
  },
  read: async (path) => base64ToBytes(await ReactNativeBlobUtil.fs.readFile(path, 'base64')),
  sha256: (path) => ReactNativeBlobUtil.fs.hash(path, 'sha256'),
  size: async (path) => Number((await ReactNativeBlobUtil.fs.stat(path)).size),
  async remove(path) {
    if (await ReactNativeBlobUtil.fs.exists(path)) await ReactNativeBlobUtil.fs.unlink(path);
  },
};

const INDEX_KEY = 'cache:index';

/**
 * CacheManager's index on the phone: one JSON map in key-value storage. (Files are removed by offline.ts, which
 * knows the folder; this keeps only the bookkeeping.) Writes are serialised so two saves cannot lose an update.
 */
export function deviceCacheStorage(): CacheStorage {
  let chain: Promise<unknown> = Promise.resolve();
  const read = async (): Promise<Record<string, LocalTrack>> => {
    const json = await kv.getItem(INDEX_KEY);
    if (!json) return {};
    try {
      const v: unknown = JSON.parse(json);
      return v && typeof v === 'object' ? (v as Record<string, LocalTrack>) : {};
    } catch {
      return {};
    }
  };
  const update = (fn: (rows: Record<string, LocalTrack>) => void) => {
    const next = chain.then(async () => {
      const rows = await read();
      fn(rows);
      await kv.setItem(INDEX_KEY, JSON.stringify(rows));
    });
    chain = next.catch(() => undefined);
    return next;
  };
  return {
    loadIndex: async () => Object.values(await read()),
    save: (track) =>
      update((rows) => {
        rows[track.infohash] = track;
      }),
    remove: (infohash) =>
      update((rows) => {
        delete rows[infohash];
      }),
  };
}
