import { beforeEach, describe, expect, it } from 'vitest';
import { CacheManager, type CatalogTrack } from '@swarmplay/core';
import { getBlobStore } from '@/lib/p2p/blob-store';
import { blobName, BrowserCacheStorage } from '@/lib/p2p/cache-storage';
import { idbAll, idbClear, idbGet } from '@/lib/p2p/idb';
import { BrowserTrackCache } from '@/lib/p2p/track-cache';

const MB = 1024 * 1024;
const track = (n: number): CatalogTrack => ({
  id: `t${n}`,
  title: `T${n}`,
  artist: 'A',
  durationS: 60,
  infohash: n.toString(16).padStart(40, '0'),
  sha256: n.toString(16).padStart(64, '0'),
  sizeBytes: MB,
  format: 'aac',
  bitrateKbps: 128,
  license: 'CC0',
  status: 'active',
});
const bytes = (n: number) => new Uint8Array(n * MB).fill(n);

describe('BrowserTrackCache behind CacheManager (IndexedDB + blob store)', () => {
  let cm: CacheManager;
  let cache: BrowserTrackCache;
  beforeEach(async () => {
    for (const s of ['local_tracks', 'local_meta', 'blobs'] as const) await idbClear(s);
    cm = new CacheManager({ storage: new BrowserCacheStorage(), capBytes: 3 * MB, policy: 'lru' });
    await cm.init();
    cache = new BrowserTrackCache(cm);
  });

  it('stores through CacheManager: index row, metadata and bytes all land together', async () => {
    expect(await cache.store(track(1), bytes(1))).toBe('cached');
    expect(cm.has(track(1).infohash)).toBe(true);
    expect((await idbGet('local_meta', track(1).infohash)) as CatalogTrack).toMatchObject({
      title: 'T1',
    });
    expect(await (await getBlobStore()).read(blobName(track(1).infohash))).not.toBeNull();
    const opened = await cache.open(track(1).infohash);
    expect(opened?.sizeBytes).toBe(MB);
    opened?.dispose();
  });

  it('usage never exceeds the cap: the oldest hot track is evicted AND its bytes are deleted', async () => {
    for (const n of [1, 2, 3]) await cache.store(track(n), bytes(1));
    await cache.store(track(4), bytes(1));
    expect(cm.usageBytes).toBeLessThanOrEqual(3 * MB);
    expect(cm.get(track(1).infohash)).toBeUndefined();
    expect(await (await getBlobStore()).read(blobName(track(1).infohash))).toBeNull(); // bytes really gone
    expect((await idbAll('local_tracks')).length).toBe(3);
  });

  it('skips caching (stream without storing) when everything is pinned and it does not fit', async () => {
    for (const n of [1, 2, 3])
      expect(await cache.store(track(n), bytes(1), { pool: 'pinned' })).toBe('cached');
    expect(await cache.store(track(4), bytes(1))).toBe('skipped');
    expect(cm.usageBytes).toBe(3 * MB);
    expect(await (await getBlobStore()).read(blobName(track(4).infohash))).toBeNull(); // nothing leaked to storage
  });

  it('heals the index if the bytes disappeared (open() returns null and drops the entry)', async () => {
    await cache.store(track(1), bytes(1));
    await (await getBlobStore()).remove(blobName(track(1).infohash));
    expect(await cache.open(track(1).infohash)).toBeNull();
    expect(cm.get(track(1).infohash)).toBeUndefined();
  });

  it('survives a reload: a fresh CacheManager over the same IndexedDB sees the saved tracks', async () => {
    await cache.store(track(1), bytes(1), { pool: 'pinned' });
    const cm2 = new CacheManager({ storage: new BrowserCacheStorage(), capBytes: 3 * MB });
    await cm2.init();
    expect(cm2.get(track(1).infohash)).toMatchObject({ pool: 'pinned', complete: true });
  });
});
