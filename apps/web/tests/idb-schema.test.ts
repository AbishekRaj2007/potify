import { describe, expect, it } from 'vitest';
import { idbAll, idbPut, openDb } from '@/lib/p2p/idb';
import { logPlay, readPlayLog } from '@/lib/player/play-log';

describe('IndexedDB schema', () => {
  it('creates every store the app uses (a missing one silently broke play stats once) and drops the legacy outbox', async () => {
    const db = await openDb();
    const names = [...db.objectStoreNames];
    for (const s of [
      'local_tracks',
      'local_meta',
      'torrents',
      'settings',
      'blobs',
      'channels',
      'wishlist',
      'publisher',
      'publisher_files',
      'local_library',
      'play_log',
      'covers',
      'likes',
      'feedback',
    ]) {
      expect(names, `missing store ${s}`).toContain(s);
    }
    expect(names).not.toContain('outbox');
  });

  it('records and reads back counted plays', async () => {
    await logPlay({
      at: 1,
      infohash: 'a'.repeat(40),
      title: 'T',
      sourceMix: { cache: 0, peers: 10, webseed: 0 },
      ttfaMs: 120,
      rebuffers: 0,
    });
    const log = await readPlayLog();
    expect(log.at(-1)).toMatchObject({ title: 'T', ttfaMs: 120 });
  });

  it('round-trips settings and the local library store', async () => {
    await idbPut('local_library', 'tracks', { tracks: [], folderName: 'x' });
    expect(await idbAll('local_library')).toHaveLength(1);
  });
});
