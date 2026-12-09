import { create } from 'zustand';
import { CacheManager, type CatalogTrack } from '@swarmplay/core';
import { AUDIO_DIR, deviceCacheStorage, deviceFiles } from '../cache/device';
import { audioPath, removeOffline, saveFromPeer, saveOffline } from '../cache/offline';
import { noteSourceFailed, rankHttps } from '../player/source-health';
import { kv } from '../storage/kv';

const GB = 1024 ** 3;
/** Phones default to 2 GB (FLAC songs are ~30 MB each, so roughly 60 songs). Changeable in Settings. */
export const DEFAULT_CAP_BYTES = 2 * GB;
export const CAP_CHOICES = [1, 2, 5, 10].map((g) => g * GB);

interface OfflineState {
  ready: boolean;
  capBytes: number;
  usageBytes: number;
  /** infohash -> on this phone and verified (saved offline, or kept after playing it from a peer) */
  saved: Record<string, true>;
  /** infohash -> saved offline on purpose (never evicted): what the Offline page lists */
  pinned: Record<string, true>;
  /** infohash -> download in progress */
  busy: Record<string, true>;
  init(): Promise<void>;
  save(t: CatalogTrack): Promise<{ ok: boolean; message?: string }>;
  /** Keep a song received from a nearby peer, if it matches its fingerprint. */
  keepFromPeer(t: CatalogTrack, bytes: Uint8Array): Promise<{ ok: boolean; message?: string }>;
  /** Read a song on this phone (to share it with a nearby peer). */
  read(t: Pick<CatalogTrack, 'infohash' | 'format'>): Promise<Uint8Array | null>;
  remove(infohash: string): Promise<void>;
  setCap(bytes: number): Promise<{ ok: boolean; message?: string }>;
}

let cm: CacheManager | null = null;

export const useOffline = create<OfflineState>((set, get) => {
  const refresh = () => {
    if (!cm) return;
    const saved: Record<string, true> = {};
    const pinned: Record<string, true> = {};
    for (const t of cm.list()) {
      if (!t.complete) continue;
      saved[t.infohash] = true;
      if (t.pool === 'pinned') pinned[t.infohash] = true;
    }
    set({ saved, pinned, usageBytes: cm.usageBytes, capBytes: cm.capBytes });
  };
  const deps = () => {
    if (!cm) throw new Error('Offline storage is not ready yet.');
    return { cm, files: deviceFiles, dir: AUDIO_DIR };
  };
  /** Downloads try this phone's best host first and remember the ones that failed. */
  const downloadDeps = () => ({
    ...deps(),
    rank: (u: string[]) => rankHttps(u),
    onSourceFailed: (url: string) => noteSourceFailed(url),
  });

  return {
    ready: false,
    capBytes: DEFAULT_CAP_BYTES,
    usageBytes: 0,
    saved: {},
    pinned: {},
    busy: {},
    async init() {
      if (cm) return;
      const stored = Number(await kv.getItem('settings:capBytes').catch(() => null));
      cm = new CacheManager({
        storage: deviceCacheStorage(),
        capBytes: stored > 0 ? stored : DEFAULT_CAP_BYTES,
      });
      await cm.init();
      await cm.purgeStale(); // a download killed with the app leaves a reservation: drop it
      refresh();
      set({ ready: true });
    },
    async save(t) {
      if (get().busy[t.infohash]) return { ok: false };
      set({ busy: { ...get().busy, [t.infohash]: true } });
      try {
        const r = await saveOffline(t, downloadDeps());
        return r.ok ? { ok: true } : { ok: false, message: r.message };
      } finally {
        const { [t.infohash]: _, ...rest } = get().busy;
        set({ busy: rest });
        refresh();
      }
    },
    async keepFromPeer(t, bytes) {
      try {
        const r = await saveFromPeer(t, bytes, deps());
        return r.ok ? { ok: true } : { ok: false, message: r.message };
      } finally {
        refresh();
      }
    },
    async read(t) {
      if (!get().saved[t.infohash]) return null;
      return deviceFiles.read(audioPath(AUDIO_DIR, t)).catch(() => null);
    },
    async remove(infohash) {
      await removeOffline(infohash, deps());
      refresh();
    },
    async setCap(bytes) {
      if (!cm) return { ok: false, message: 'Offline storage is not ready yet.' };
      const r = await cm.setCap(bytes);
      if (!r.ok)
        return {
          ok: false,
          message: 'Your saved songs take more space than that. Remove some first.',
        };
      // A lower limit may evict unpinned songs: delete their files too.
      await Promise.all(r.value.evicted.map((h) => removeOffline(h, deps())));
      await kv.setItem('settings:capBytes', String(bytes));
      refresh();
      return { ok: true };
    },
  };
});

/** Where the player finds a saved song, or null to stream it from the web seed. */
export function localPathOf(track: Pick<CatalogTrack, 'infohash' | 'format'>): string | null {
  return useOffline.getState().saved[track.infohash] ? audioPath(AUDIO_DIR, track) : null;
}
