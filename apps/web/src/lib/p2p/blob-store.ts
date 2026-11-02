'use client';
import { idbDelete, idbGet, idbPut, idbClear } from './idb';

/**
 * Where audio bytes live. OPFS is preferred (plan.md section 2); IndexedDB blobs are the fallback
 * for browsers where OPFS writes aren't available (older Safari has no `createWritable` on the main thread).
 * Only `BrowserTrackCache` (behind CacheManager) may call write/remove. Nothing else writes audio.
 */
export interface BlobStore {
  readonly kind: 'opfs' | 'idb';
  write(name: string, data: Uint8Array, type: string): Promise<void>;
  read(name: string): Promise<Blob | null>;
  remove(name: string): Promise<void>;
  clear(): Promise<void>;
}

const DIR = 'audio';

async function opfsDir(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(DIR, { create: true });
}

class OpfsBlobStore implements BlobStore {
  readonly kind = 'opfs' as const;
  async write(name: string, data: Uint8Array, _type: string) {
    const dir = await opfsDir();
    const handle = await dir.getFileHandle(name, { create: true });
    const w = await (
      handle as FileSystemFileHandle & { createWritable(): Promise<FileSystemWritableFileStream> }
    ).createWritable();
    try {
      await w.write(data as unknown as BufferSource);
    } finally {
      await w.close();
    }
  }
  async read(name: string) {
    try {
      const dir = await opfsDir();
      return await (await dir.getFileHandle(name)).getFile();
    } catch {
      return null;
    }
  }
  async remove(name: string) {
    try {
      await (await opfsDir()).removeEntry(name);
    } catch {
      // already gone
    }
  }
  async clear() {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(DIR, { recursive: true }).catch(() => undefined);
  }
}

class IdbBlobStore implements BlobStore {
  readonly kind = 'idb' as const;
  // Stored as raw bytes, not a Blob: Safari/WebKit often fails to store Blobs in IndexedDB ("Error preparing Blob/File
  // data to be stored in object store"), while an ArrayBuffer is reliable everywhere. Old Blob rows are still read.
  async write(name: string, data: Uint8Array, type: string) {
    await idbPut('blobs', name, { type, bytes: data.slice().buffer });
  }
  async read(name: string) {
    const v = await idbGet<Blob | { type: string; bytes: ArrayBuffer }>('blobs', name);
    if (!v) return null;
    return v instanceof Blob ? v : new Blob([v.bytes], { type: v.type });
  }
  async remove(name: string) {
    await idbDelete('blobs', name);
  }
  async clear() {
    await idbClear('blobs');
  }
}

let store: Promise<BlobStore> | null = null;

/** Pick OPFS if a probe write/read round-trips, else IndexedDB. */
export function getBlobStore(): Promise<BlobStore> {
  store ??= (async () => {
    try {
      if (
        typeof navigator !== 'undefined' &&
        typeof navigator.storage?.getDirectory === 'function'
      ) {
        const opfs = new OpfsBlobStore();
        await opfs.write('.probe', new Uint8Array([1]), 'application/octet-stream');
        const ok = (await opfs.read('.probe'))?.size === 1;
        await opfs.remove('.probe');
        if (ok) return opfs;
      }
    } catch {
      // fall through to IndexedDB
    }
    return new IdbBlobStore();
  })();
  return store;
}
