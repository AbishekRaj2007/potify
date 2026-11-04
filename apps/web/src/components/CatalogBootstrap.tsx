'use client';
import { useEffect } from 'react';
import { useAvailability } from '@/lib/catalog/availability';
import { useCatalog } from '@/lib/catalog/store';
import { readWishlist, removeFromWishlist } from '@/lib/catalog/wishlist';
import { useLobby } from '@/lib/lobby/lobby';
import { usePublicSwarm } from '@/lib/lobby/public-swarm';
import { getServices } from '@/lib/p2p/services';
import { setPresenceInputs } from '@/lib/presence/inputs';
import { useNotices } from '@/lib/presence/network-store';

const whenIdle = (fn: () => void) => {
  const run = () =>
    'requestIdleCallback' in window
      ? window.requestIdleCallback(fn, { timeout: 3000 })
      : setTimeout(fn, 1500);
  if (document.readyState === 'complete') run();
  else window.addEventListener('load', run, { once: true });
};

/**
 * Starts the on-device machinery, all deferred until the page has rendered (so none of it competes with LCP):
 *  - samples the browser facts that decide whether we may seed (visibility, saveData, online)
 *  - loads + refreshes the signed catalog, registers the root-scope worker, warms the cache services
 *  - asks the tracker which songs currently have peers (availability badges, wishlist)
 *  - drops any cached track that a subscribed channel has since blocked
 *  - fills in missing covers for songs that were already on this device
 * Renders nothing.
 */
export function CatalogBootstrap() {
  const tracks = useCatalog((s) => s.tracks);
  const nearbyTracks = useCatalog((s) => s.nearbyTracks);
  const publicTracks = useCatalog((s) => s.publicTracks);
  const blocked = useCatalog((s) => s.blocked);
  const seeders = useAvailability((s) => s.seeders);

  useEffect(() => {
    const conn = (navigator as Navigator & { connection?: EventTarget & { saveData?: boolean } })
      .connection;
    const sample = () =>
      setPresenceInputs({
        online: navigator.onLine,
        tabVisible: document.visibilityState === 'visible',
        saveData: conn?.saveData === true,
      });
    sample();
    document.addEventListener('visibilitychange', sample);
    window.addEventListener('online', sample);
    window.addEventListener('offline', sample);
    conn?.addEventListener?.('change', sample);
    void useCatalog.getState().load();
    whenIdle(() => {
      void getServices().catch((e) =>
        console.warn('[services]', e instanceof Error ? e.message : e),
      );
      registerShellWorker();
      void useLobby.getState().autoStart(); // rejoin the lobby if you were in it last time
      void usePublicSwarm.getState().autoStart(); // ...and the public swarm, if you opted in
      void import('@/lib/music/cover-backfill').then((m) => m.backfillCovers()); // covers for songs added before covers existed
    });
    const refreshCatalog = setInterval(
      () => document.visibilityState === 'visible' && void useCatalog.getState().refresh(),
      10 * 60_000,
    );
    return () => {
      document.removeEventListener('visibilitychange', sample);
      window.removeEventListener('online', sample);
      window.removeEventListener('offline', sample);
      conn?.removeEventListener?.('change', sample);
      clearInterval(refreshCatalog);
    };
  }, []);

  // Availability: scrape the tracker now and then once a minute while the tab is visible.
  useEffect(() => {
    const hashes = [...tracks, ...nearbyTracks, ...publicTracks].map((t) => t.infohash);
    if (hashes.length === 0) return;
    const tick = () =>
      document.visibilityState === 'visible' && void useAvailability.getState().refresh(hashes);
    whenIdle(tick);
    const id = setInterval(tick, 60_000);
    return () => clearInterval(id);
  }, [tracks, nearbyTracks, publicTracks]);

  useEffect(() => {
    if (blocked.size > 0) whenIdle(() => void getServices().then((s) => s.purgeBlocked()));
  }, [blocked]);

  // Wishlist: a requested song that now has peers is announced once and fetched automatically.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const wanted = (await readWishlist().catch(() => [])).filter(
        (t) => (seeders[t.infohash] ?? 0) > 0 && !blocked.has(t.sha256),
      );
      for (const t of wanted) {
        if (cancelled) return;
        await removeFromWishlist(t.infohash);
        useNotices
          .getState()
          .push('success', `"${t.title}" is available now. Saving it to your device.`);
        try {
          const svc = await getServices();
          const handle = await svc.fetcher.fetch(t);
          void handle.done.finally(() => handle.cancel());
        } catch {
          // will be fetched when played
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [seeders, blocked]);

  return null;
}

/** Register the root-scope worker and hand it the app shell URLs so the offline library works after the first visit. */
function registerShellWorker(): void {
  if (!('serviceWorker' in navigator)) return;
  void navigator.serviceWorker
    .register('/sw.js', { scope: '/' })
    .then(async () => {
      const reg = await navigator.serviceWorker.ready;
      const same = performance
        .getEntriesByType('resource')
        .map((r) => r.name)
        .filter(
          (n) =>
            n.startsWith(location.origin) && !n.includes('/audio/') && !n.includes('/catalog/'),
        );
      reg.active?.postMessage({ type: 'warm', urls: [location.href, '/library', '/', ...same] });
    })
    .catch(() => undefined);
}
