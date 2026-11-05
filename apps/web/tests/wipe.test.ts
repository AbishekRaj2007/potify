import { beforeAll, describe, expect, it, vi } from 'vitest';
import { deleteCover, hasCover, putCover } from '@/lib/music/covers';
import { idbAll, idbGet, idbPut } from '@/lib/p2p/idb';
import { logPlay, readPlayLog } from '@/lib/player/play-log';
import { logFeedback, readFeedback } from '@/lib/taste/feedback';
import { wipeLibraryData } from '@/lib/p2p/wipe';

describe('clear everything (the parts the cache does not own)', () => {
  beforeAll(() => {
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined });
    vi.stubGlobal('window', { dispatchEvent: () => true });
    vi.stubGlobal('CustomEvent', class {});
  });

  it('removes covers, folder list, shared songs and nearby channels; keeps keys, settings and the built-in channel', async () => {
    await putCover('seed-1', Uint8Array.from([1]));
    await idbPut('local_library', 'tracks', { tracks: [{ id: 'local:a' }], folderName: 'Music' });
    await idbPut('publisher_files', 'sha', { bytes: new ArrayBuffer(1) });
    await idbPut('wishlist', 'h', { infohash: 'h' });
    await idbPut('publisher', 'state', { tracks: [{ track: { infohash: 'h' } }] });
    await idbPut('publisher', 'keys', { publicKey: 'k', privateKey: 'p' });
    await idbPut('settings', 'cacheCapBytes', 123);
    await idbPut('channels', 'builtin-key', { publicKey: 'builtin-key', builtin: true });
    await idbPut('channels', 'nearby-key', { publicKey: 'nearby-key', lobby: true });

    await logPlay({
      at: 1,
      infohash: 'a'.repeat(40),
      title: 'T',
      sourceMix: { cache: 0, peers: 0, webseed: 0 },
      ttfaMs: null,
      rebuffers: 0,
    });
    await logFeedback({ kind: 'skip', at: 1, infohash: 'a'.repeat(40), artist: 'A' });
    await idbPut('likes', 'a'.repeat(40), { at: 1, track: { infohash: 'a'.repeat(40) } });

    await wipeLibraryData();

    expect(await readPlayLog()).toEqual([]);
    expect(await readFeedback()).toEqual([]);
    expect(await idbAll('likes')).toEqual([]);

    expect(await hasCover('seed-1')).toBe(false);
    expect(await idbGet('local_library', 'tracks')).toBeUndefined();
    expect(await idbGet('publisher_files', 'sha')).toBeUndefined();
    expect(await idbGet('wishlist', 'h')).toBeUndefined();
    expect(await idbGet('publisher', 'state')).toBeUndefined();
    expect(await idbGet('publisher', 'keys')).toBeTruthy();
    expect(await idbGet('settings', 'cacheCapBytes')).toBe(123);
    expect((await idbAll<{ publicKey: string }>('channels')).map((c) => c.publicKey)).toEqual([
      'builtin-key',
    ]);
  });

  it('deleting one cover leaves the others', async () => {
    await putCover('a', Uint8Array.from([1]));
    await putCover('b', Uint8Array.from([2]));
    await deleteCover('a');
    expect(await hasCover('a')).toBe(false);
    expect(await hasCover('b')).toBe(true);
  });
});
