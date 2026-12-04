import { create } from 'zustand';
import { webSeedUrls, type CatalogTrack } from '@swarmplay/core';
import { loadChannel } from '../catalog/load-channel';
import { BUILTIN_CHANNEL, CATALOG_TIMEOUT_MS } from '../config';
import { snapshotStore } from '../storage/kv';

/**
 * The on-device catalog (the web's lib/catalog/store.ts, for one channel). There is no server database: the phone
 * fetches the signed catalog, verifies it against the pinned key and keeps the verified copy for offline use.
 */
interface CatalogState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  channelName: string;
  tracks: CatalogTrack[];
  blocked: string[];
  /** Short, user-facing; set when the network failed but a saved copy is shown, or when nothing could load. */
  notice: string | null;
  from: 'network' | 'saved' | null;
  load(): Promise<void>;
}

export const useCatalog = create<CatalogState>((set, get) => ({
  status: 'idle',
  channelName: BUILTIN_CHANNEL.name,
  tracks: [],
  blocked: [],
  notice: null,
  from: null,
  async load() {
    if (get().status === 'loading') return;
    set({ status: 'loading' });
    const r = await loadChannel(BUILTIN_CHANNEL, {
      fetchFn: fetch,
      store: snapshotStore(BUILTIN_CHANNEL.publicKey),
      timeoutMs: CATALOG_TIMEOUT_MS,
    });
    if (!r.ok) return set({ status: 'error', notice: r.message });
    set({
      status: 'ready',
      channelName: r.value.name,
      tracks: r.value.tracks,
      blocked: r.value.blocked,
      notice: r.value.notice,
      from: r.value.from,
    });
  },
}));

/** Only songs with a hosted copy (web seed) can play on the phone until peer-to-peer arrives. */
export const isPlayable = (t: CatalogTrack): boolean => webSeedUrls(t).length > 0;
