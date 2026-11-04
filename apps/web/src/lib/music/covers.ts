'use client';
import { useEffect, useState } from 'react';
import { idbClear, idbDelete, idbGet, idbPut } from '../p2p/idb';

/**
 * Cover thumbnails on this device. Keyed by the same "seed" the gradient placeholder uses (a catalog song's sha256, or the
 * id-derived seed of a song from your own folder), so any place that draws a Cover can look its picture up. Stored as
 * raw bytes (not a Blob: Safari often fails to store Blobs in IndexedDB) and shown through object URLs kept in memory.
 */
const urls = new Map<string, string | null>();
export const COVER_CHANGED = 'swarmplay:cover-changed';
const CHANGED = COVER_CHANGED;

export async function putCover(key: string, jpeg: Uint8Array): Promise<void> {
  await idbPut('covers', key, { bytes: jpeg.slice().buffer });
  const old = urls.get(key);
  if (old) URL.revokeObjectURL(old);
  urls.delete(key);
  window.dispatchEvent(new CustomEvent(CHANGED, { detail: key }));
}

/** Forget one cover (its song is gone). */
export async function deleteCover(key: string): Promise<void> {
  await idbDelete('covers', key).catch(() => undefined);
  const old = urls.get(key);
  if (old) URL.revokeObjectURL(old);
  urls.delete(key);
  if (typeof window !== 'undefined')
    window.dispatchEvent(new CustomEvent(CHANGED, { detail: key }));
}

/** Forget every cover ("Clear everything"). */
export async function deleteAllCovers(): Promise<void> {
  await idbClear('covers').catch(() => undefined);
  for (const u of urls.values()) if (u) URL.revokeObjectURL(u);
  urls.clear();
}

export async function hasCover(key: string): Promise<boolean> {
  if (urls.get(key)) return true;
  return Boolean(await idbGet('covers', key).catch(() => undefined));
}

export async function getCoverUrl(key: string): Promise<string | null> {
  const known = urls.get(key);
  if (known !== undefined) return known;
  try {
    const row = await idbGet<{ bytes: ArrayBuffer }>('covers', key);
    const url = row ? URL.createObjectURL(new Blob([row.bytes], { type: 'image/jpeg' })) : null;
    urls.set(key, url);
    return url;
  } catch {
    return null; // storage unavailable: the gradient stays
  }
}

/** The cover's object URL for a seed, or null (draw the gradient). Updates when a cover is saved for that seed. */
export function useCover(key: string | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!key) return setUrl(null);
    let live = true;
    const load = () => void getCoverUrl(key).then((u) => live && setUrl(u));
    load();
    const onChange = (e: Event) => {
      if ((e as CustomEvent<string>).detail === key) load();
    };
    window.addEventListener(CHANGED, onChange);
    return () => {
      live = false;
      window.removeEventListener(CHANGED, onChange);
    };
  }, [key]);
  return url;
}
