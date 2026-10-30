'use client';
import { useCallback, useEffect, useState } from 'react';
import type { CatalogTrack, LocalTrack } from '@swarmplay/core';
import { getServices } from '@/lib/p2p/services';
import { idbAll } from '@/lib/p2p/idb';

export const CACHE_CHANGED = 'swarmplay:cache-changed';
export const notifyCacheChanged = () => window.dispatchEvent(new Event(CACHE_CHANGED));

/** The local cache index (which tracks are saved, pinned or hot) plus their stored metadata. */
export function useLocalTracks() {
  const [local, setLocal] = useState<LocalTrack[]>([]);
  const [meta, setMeta] = useState<Record<string, CatalogTrack>>({});
  const [ready, setReady] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const svc = await getServices();
      setLocal(svc.cache.list());
      const rows = await idbAll<CatalogTrack>('local_meta');
      setMeta(Object.fromEntries(rows.map((r) => [r.infohash, r])));
    } finally {
      setReady(true);
    }
  }, []);

  useEffect(() => {
    void refresh();
    window.addEventListener(CACHE_CHANGED, refresh);
    return () => window.removeEventListener(CACHE_CHANGED, refresh);
  }, [refresh]);

  return { local, meta, ready, refresh };
}
