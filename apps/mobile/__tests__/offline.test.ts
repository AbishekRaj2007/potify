import { CacheManager, MemoryCacheStorage, type CatalogTrack } from '@swarmplay/core';
import {
  audioPath,
  removeOffline,
  saveFromPeer,
  saveOffline,
  type FileOps,
} from '../src/cache/offline';

const MB = 1024 * 1024;
const DIR = '/data/audio';
const GOOD_PEER_SHA = 'c'.repeat(64);

const song = (n: number, over: Partial<CatalogTrack> = {}): CatalogTrack => ({
  id: `h${n}`,
  title: `Song ${n}`,
  artist: 'Artist',
  durationS: 200,
  infohash: n.toString(16).padStart(40, '0'),
  sha256: n.toString(16).padStart(64, 'a'),
  sizeBytes: 30 * MB,
  format: 'flac',
  bitrateKbps: 900,
  license: 'CC-BY-4.0',
  webSeedUrl: `https://example.org/audio/${n}.flac`,
  status: 'active',
  ...over,
});

/** A pretend disk: downloads write the "served" file for that URL. */
function fakeFiles(served: Record<string, { sha256: string; size: number }>) {
  const disk = new Map<string, { sha256: string; size: number }>();
  const files: FileOps & { disk: typeof disk } = {
    disk,
    async download(url, path, signal) {
      if (signal?.aborted) throw new Error('aborted');
      const f = served[url];
      if (!f) throw new Error('HTTP 404');
      disk.set(path, f);
    },
    async write(path, bytes) {
      // the "hash" of written bytes: the first byte marks good (1) or bad (0) data in these tests
      disk.set(path, {
        sha256: bytes[0] === 1 ? GOOD_PEER_SHA : 'f'.repeat(64),
        size: bytes.length,
      });
    },
    read: async () => new Uint8Array(0),
    sha256: async (p) => disk.get(p)?.sha256 ?? '',
    size: async (p) => disk.get(p)?.size ?? 0,
    remove: async (p) => void disk.delete(p),
  };
  return files;
}

const serving = (...tracks: CatalogTrack[]) =>
  Object.fromEntries(
    tracks.map((t) => [t.webSeedUrl as string, { sha256: t.sha256, size: t.sizeBytes }]),
  );

async function manager(capMB: number) {
  const cm = new CacheManager({ storage: new MemoryCacheStorage(), capBytes: capMB * MB });
  await cm.init();
  return cm;
}

describe('saveOffline', () => {
  it('downloads, verifies the hash and saves the song as pinned', async () => {
    const t = song(1);
    const cm = await manager(500);
    const files = fakeFiles(serving(t));
    const r = await saveOffline(t, { cm, files, dir: DIR });
    expect(r).toEqual({ ok: true, path: audioPath(DIR, t) });
    expect(cm.get(t.infohash)).toMatchObject({ complete: true, pool: 'pinned' });
    expect(cm.usageBytes).toBe(t.sizeBytes);
  });

  it('deletes a file that does not match the catalog sha256 and releases the space (rule 5)', async () => {
    const t = song(2);
    const cm = await manager(500);
    const files = fakeFiles({
      [t.webSeedUrl as string]: { sha256: 'f'.repeat(64), size: t.sizeBytes },
    });
    const r = await saveOffline(t, { cm, files, dir: DIR });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.message).toMatch(/did not match/);
    expect(cm.has(t.infohash)).toBe(false);
    expect(cm.usageBytes).toBe(0);
    expect(files.disk.size).toBe(0);
  });

  it('rejects a file of the wrong size even when the hash string matches', async () => {
    const t = song(3);
    const cm = await manager(500);
    const files = fakeFiles({ [t.webSeedUrl as string]: { sha256: t.sha256, size: 1 } });
    expect((await saveOffline(t, { cm, files, dir: DIR })).ok).toBe(false);
    expect(cm.usageBytes).toBe(0);
  });

  it('refuses when pinned songs would exceed the storage limit (never above the cap, rule 4)', async () => {
    const a = song(4);
    const b = song(5);
    const cm = await manager(40); // room for one 30 MB song
    const files = fakeFiles(serving(a, b));
    expect((await saveOffline(a, { cm, files, dir: DIR })).ok).toBe(true);
    const r = await saveOffline(b, { cm, files, dir: DIR });
    expect(!r.ok && r.message).toMatch(/storage limit/);
    expect(cm.usageBytes).toBeLessThanOrEqual(40 * MB);
    expect(cm.has(a.infohash)).toBe(true); // pinned is never evicted
  });

  it('releases the reservation when the download fails or is cancelled', async () => {
    const t = song(6);
    const cm = await manager(500);
    expect((await saveOffline(t, { cm, files: fakeFiles({}), dir: DIR })).ok).toBe(false);
    expect(cm.has(t.infohash)).toBe(false);
    const ctl = new AbortController();
    ctl.abort();
    const r = await saveOffline(t, {
      cm,
      files: fakeFiles(serving(t)),
      dir: DIR,
      signal: ctl.signal,
    });
    expect(!r.ok && r.message).toMatch(/cancelled/);
    expect(cm.usageBytes).toBe(0);
  });

  it('falls through to a mirror when the primary is down or serves the wrong file', async () => {
    const t = song(30, {
      mirrors: ['https://dead.example/30.flac', 'https://good.example/30.flac'],
    });
    const cm = await manager(500);
    const files = fakeFiles({
      [t.webSeedUrl as string]: { sha256: 'f'.repeat(64), size: t.sizeBytes }, // wrong bytes
      'https://good.example/30.flac': { sha256: t.sha256, size: t.sizeBytes },
    });
    const r = await saveOffline(t, { cm, files, dir: DIR });
    expect(r.ok).toBe(true);
    expect(cm.get(t.infohash)?.complete).toBe(true);
  });

  it('tries the best-ranked source first and reports the ones that failed', async () => {
    const t = song(32, {
      mirrors: ['https://dead.example/32.flac', 'https://good.example/32.flac'],
    });
    const cm = await manager(500);
    const tried: string[] = [];
    const files = fakeFiles({
      'https://good.example/32.flac': { sha256: t.sha256, size: t.sizeBytes },
    });
    const download = files.download;
    files.download = (url, path, signal) => {
      tried.push(url);
      return download(url, path, signal);
    };
    const failed: string[] = [];
    const r = await saveOffline(t, {
      cm,
      files,
      dir: DIR,
      rank: (u) => [...u].reverse(), // pretend this phone knows the last mirror is best
      onSourceFailed: (url) => failed.push(url),
    });
    expect(r.ok).toBe(true);
    expect(tried).toEqual(['https://good.example/32.flac']);
    expect(failed).toEqual([]);

    const t2 = song(33, { mirrors: ['https://dead.example/33.flac'] });
    await saveOffline(t2, { cm, files, dir: DIR, onSourceFailed: (url) => failed.push(url) });
    expect(failed).toEqual([t2.webSeedUrl, 'https://dead.example/33.flac']);
  });

  it('keeps nothing when every source fails or is wrong', async () => {
    const t = song(31, { mirrors: ['https://dead.example/31.flac'] });
    const cm = await manager(500);
    const files = fakeFiles({ [t.webSeedUrl as string]: { sha256: 'f'.repeat(64), size: 1 } });
    const r = await saveOffline(t, { cm, files, dir: DIR });
    expect(r.ok).toBe(false);
    expect(files.disk.size).toBe(0);
    expect(cm.usageBytes).toBe(0);
  });

  it('never downloads over plain http or without a hosted copy', async () => {
    const cm = await manager(500);
    const files = fakeFiles({});
    expect(
      (
        await saveOffline(song(7, { webSeedUrl: 'http://example.org/x.flac' }), {
          cm,
          files,
          dir: DIR,
        })
      ).ok,
    ).toBe(false);
    expect((await saveOffline(song(8, { webSeedUrl: null }), { cm, files, dir: DIR })).ok).toBe(
      false,
    );
    expect(cm.usageBytes).toBe(0);
  });

  it('removing a saved song deletes both the index entry and the file', async () => {
    const t = song(9);
    const cm = await manager(500);
    const files = fakeFiles(serving(t));
    await saveOffline(t, { cm, files, dir: DIR });
    await removeOffline(t.infohash, { cm, files, dir: DIR });
    expect(cm.has(t.infohash)).toBe(false);
    expect(files.disk.size).toBe(0);
  });
});

describe('saveFromPeer (bytes from a nearby stranger)', () => {
  const peerSong = song(20, { sha256: GOOD_PEER_SHA, sizeBytes: 4, webSeedUrl: null });

  it('keeps bytes that match the fingerprint, as an evictable played song', async () => {
    const cm = await manager(500);
    const files = fakeFiles({});
    const r = await saveFromPeer(peerSong, Uint8Array.from([1, 2, 3, 4]), { cm, files, dir: DIR });
    expect(r.ok).toBe(true);
    expect(cm.get(peerSong.infohash)).toMatchObject({ complete: true, pool: 'hot' });
  });

  it('deletes bytes that do not match, and frees the space', async () => {
    const cm = await manager(500);
    const files = fakeFiles({});
    const r = await saveFromPeer(peerSong, Uint8Array.from([0, 2, 3, 4]), { cm, files, dir: DIR });
    expect(!r.ok && r.message).toMatch(/fingerprint/);
    expect(cm.has(peerSong.infohash)).toBe(false);
    expect(files.disk.size).toBe(0);
  });

  it('refuses a truncated transfer before writing anything', async () => {
    const cm = await manager(500);
    const files = fakeFiles({});
    expect(
      (await saveFromPeer(peerSong, Uint8Array.from([1, 2]), { cm, files, dir: DIR })).ok,
    ).toBe(false);
    expect(cm.usageBytes).toBe(0);
  });
});
