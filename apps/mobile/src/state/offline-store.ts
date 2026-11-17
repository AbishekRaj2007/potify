import { create } from 'zustand';
import { CacheManager, type CatalogTrack } from '@swarmplay/core';
import { AUDIO_DIR, deviceCacheStorage, deviceFiles } from '../cache/device';
import { audioPath, removeOffline, saveOffline } from '../cache/offline';
import { kv } from '../storage/kv';

const GB = 1024 ** 3;
/** Phones default to 2 GB (FLAC songs are ~30 MB each, so roughly 60 songs). Changeable in Settings. */
export const DEFAULT_CAP_BYTES = 2 * GB;
export const CAP_CHOICES = [1, 2, 5, 10].map((g) => g * GB);

interface OfflineState {
  ready: boolean;
  capBytes: number;
  usageBytes: number;
  /** infohash -> saved and verified */
  saved: Record<string, true>;
  /** infohash -> download in progress */
  busy: Record<string, true>;
  init(): Promise<void>;
  save(t: CatalogTrack): Promise<{ ok: boolean; message?: string }>;
  remove(infohash: string): Promise<void>;
  setCap(bytes: number): Promise<{ ok: boolean; message?: string }>;
}

let cm: CacheManager | null = null;

export const useOffline = create<OfflineState>((set, get) => {
  const refresh = () => {
    if (!cm) return;
    const saved: Record<string, true> = {};
    for (const t of cm.list()) if (t.complete) saved[t.infohash] = true;
    set({ saved, usageBytes: cm.usageBytes, capBytes: cm.capBytes });
  };
  const deps = () => {
    if (!cm) throw new Error('Offline storage is not ready yet.');
    return { cm, files: deviceFiles, dir: AUDIO_DIR };
  };

  return {
    ready: false,
    capBytes: DEFAULT_CAP_BYTES,
    usageBytes: 0,
    saved: {},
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
        const r = await saveOffline(t, deps());
        return r.ok ? { ok: true } : { ok: false, message: r.message };
      } finally {
        const { [t.infohash]: _, ...rest } = get().busy;
        set({ busy: rest });
        refresh();
      }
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
