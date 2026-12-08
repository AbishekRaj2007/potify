'use client';
import {
  CacheManager,
  TrackFetcher,
  createHttpTransport,
  effectiveCap,
  sha256Hex,
  type CatalogTrack,
  type FetchReport,
  type Settings,
} from '@swarmplay/core';
import { createBrowserSwarmTransport } from './browser-transport';
import { BrowserCacheStorage } from './cache-storage';
import { idbGet } from './idb';
import { createRtcTransport } from './rtc';
import { probeTrackers, torrentsBlocked } from './tracker-probe';
import { SeedingController } from './seeding';
import { loadSourceStats } from './source-stats';
import { useSettings } from './settings-store';
import { BrowserTrackCache } from './track-cache';
import { useCatalog } from '../catalog/store';
import { setPresenceInputs, usePresenceInputs } from '../presence/inputs';

/**
 * The browser-side object graph, created once per tab:
 *   settings -> CacheManager (cap, pools, eviction) -> BrowserTrackCache (OPFS/IDB writes)
 *   TrackFetcher (cache -> peers -> web seed) -> reports -> outbox -> /api/play-events
 *   SeedingController (serve cached tracks to peers while the rules allow)
 */
export interface Services {
  cache: CacheManager;
  fetcher: TrackFetcher;
  seeding: SeedingController;
  settings: () => Settings;
  applySettings(patch: Partial<Settings>): Promise<{ ok: boolean; message?: string }>;
  isBlocked(sha256: string): boolean;
  /** Drop (and stop seeding) any cached track whose hash is on a subscribed channel's blocklist. */
  purgeBlocked(): Promise<void>;
  onReport(cb: (r: FetchReport) => void): () => void;
  pin(track: CatalogTrack): Promise<{ ok: boolean; message?: string }>;
  unpin(track: CatalogTrack): Promise<void>;
  storageEstimate(): Promise<{ usage: number; quota: number } | null>;
  /** Keep bytes we already hold (e.g. a just-uploaded song) through CacheManager, then offer them to peers. */
  storeLocal(
    track: CatalogTrack,
    bytes: Uint8Array,
    pool?: 'pinned' | 'hot',
  ): Promise<'cached' | 'skipped'>;
}

let servicesPromise: Promise<Services> | null = null;

export function getServices(): Promise<Services> {
  servicesPromise ??= create().catch((e) => {
    servicesPromise = null;
    throw e;
  });
  return servicesPromise;
}

async function quota(): Promise<number | null> {
  try {
    const e = await navigator.storage?.estimate?.();
    return e?.quota ?? null;
  } catch {
    return null;
  }
}

async function create(): Promise<Services> {
  const settings = await useSettings.getState().load();
  const cap = effectiveCap(settings.maxCacheBytes, await quota());
  const cache = new CacheManager({
    storage: new BrowserCacheStorage(),
    capBytes: cap,
    donatedCapBytes: settings.donateBytes,
    policy: settings.evictionPolicy,
  });
  await cache.init();
  const seeding = new SeedingController(cache);
  await seeding.init();

  void probeTrackers(); // learn early whether this network blocks torrent trackers (decides the peer path order)

  const reportListeners = new Set<(r: FetchReport) => void>();

  const fetcher = new TrackFetcher({
    cache: new BrowserTrackCache(cache),
    swarm: createBrowserSwarmTransport(),
    rtc: createRtcTransport(),
    preferRtc: torrentsBlocked,
    // Web sources are tried best first by this device's record of each host (lib/p2p/source-stats.ts).
    http: createHttpTransport(fetch, { stats: await loadSourceStats() }),
    isBlocked: (h) => useCatalog.getState().blocked.has(h),
    sha256: sha256Hex,
    onReport: (r) => {
      reportListeners.forEach((cb) => cb(r));
      window.dispatchEvent(new Event('swarmplay:cache-changed'));
      // Newly cached bytes can now be offered to other peers.
      if (r.cached === 'cached') void seeding.onCached(r.infohash);
    },
  });

  const reapply = () =>
    void seeding.apply(usePresenceInputs.getState(), useSettings.getState().settings);
  usePresenceInputs.subscribe(reapply);
  seeding.onCapChange = (under) => setPresenceInputs({ underBandwidthCap: under });
  setPresenceInputs({ seedingEnabled: settings.helpNetwork });
  reapply();

  const trackCache = new BrowserTrackCache(cache);
  const services: Services = {
    cache,
    fetcher,
    seeding,
    settings: () => useSettings.getState().settings,

    async applySettings(patch) {
      const next = await useSettings.getState().update(patch);
      const newCap = effectiveCap(next.maxCacheBytes, await quota());
      cache.setPolicy(next.evictionPolicy);
      const r = await cache.setCap(newCap, next.donateBytes);
      setPresenceInputs({ seedingEnabled: next.helpNetwork });
      reapply();
      return r.ok
        ? { ok: true }
        : {
            ok: false,
            message: 'Saved offline songs already use more space than that. Remove some first.',
          };
    },

    isBlocked: (h) => useCatalog.getState().blocked.has(h),
    async purgeBlocked() {
      const blocked = useCatalog.getState().blocked;
      if (blocked.size === 0) return;
      for (const t of cache.list()) {
        const meta = await idbGet<CatalogTrack>('local_meta', t.infohash);
        if (meta && blocked.has(meta.sha256)) {
          await seeding.unseed(t.infohash);
          await cache.remove(t.infohash);
        }
      }
      window.dispatchEvent(new Event('swarmplay:cache-changed'));
    },

    onReport(cb) {
      reportListeners.add(cb);
      return () => reportListeners.delete(cb);
    },

    async pin(track) {
      if (cache.get(track.infohash)?.complete) {
        const r = await cache.pin(track.infohash);
        return r.ok
          ? { ok: true }
          : {
              ok: false,
              message: 'Not enough space to pin this song. Raise the cache size in Settings.',
            };
      }
      try {
        const handle = await fetcher.fetch(track, { pool: 'pinned' });
        const report = await handle.done;
        handle.cancel();
        return report.cached === 'skipped'
          ? {
              ok: false,
              message:
                'Not enough space to save this song offline. Raise the cache size in Settings.',
            }
          : { ok: true };
      } catch (e) {
        return { ok: false, message: e instanceof Error ? e.message : 'Could not save this song.' };
      }
    },
    async unpin(track) {
      await cache.unpin(track.infohash);
    },
    async storeLocal(track, bytes, pool) {
      const r = await trackCache.store(track, bytes, { pool });
      if (r === 'cached') void seeding.onCached(track.infohash);
      window.dispatchEvent(new Event('swarmplay:cache-changed'));
      return r;
    },
    async storageEstimate() {
      try {
        const e = await navigator.storage?.estimate?.();
        return e ? { usage: e.usage ?? 0, quota: e.quota ?? 0 } : null;
      } catch {
        return null;
      }
    },
  };
  return services;
}
