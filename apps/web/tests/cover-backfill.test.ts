import { beforeEach, describe, expect, it, vi } from 'vitest';
import { idbPut } from '@/lib/p2p/idb';

const captured: Array<{ key: string; size: number }> = [];
const resolve = vi.fn(async (id: string, _mayPrompt?: boolean) =>
  id === 'local:aaa' ? new File(['x'], 'a.mp3') : null,
);

vi.mock('@/lib/music/cover-capture', () => ({
  captureCoverFromFile: (file: Blob, key: string) => captured.push({ key, size: file.size }),
}));
vi.mock('@/lib/music/local-library', () => ({
  resolveLocalFile: (id: string, mayPrompt?: boolean) => resolve(id, mayPrompt),
  useLocalLibrary: {
    getState: () => ({
      load: async () => undefined,
      tracks: [{ id: 'local:aaa' }, { id: 'local:bbb' }],
    }),
  },
}));
vi.mock('@/lib/p2p/blob-store', () => ({
  getBlobStore: async () => ({
    read: async (name: string) => (name.startsWith('ih1') ? new Blob(['abc']) : null),
  }),
}));

const { backfillCovers } = await import('@/lib/music/cover-backfill');

describe('cover backfill', () => {
  beforeEach(() => {
    captured.length = 0;
    resolve.mockClear();
  });

  it('reads songs already on the device: folder songs it can open, and cached songs, without prompting', async () => {
    await idbPut('local_meta', 'ih1', { infohash: 'ih1', sha256: 'sha-1' });
    await idbPut('local_meta', 'ih2', { infohash: 'ih2', sha256: 'sha-2' }); // bytes gone: skipped

    await backfillCovers();

    expect(captured.map((c) => c.key).sort()).toEqual(['aaa'.padEnd(64, '0'), 'sha-1'].sort());
    expect(resolve).toHaveBeenCalledWith('local:aaa', false); // the page never asks for folder permission by itself
  });

  it('asks for folder permission only when the person pressed the button', async () => {
    await backfillCovers(true);
    expect(resolve).toHaveBeenCalledWith('local:bbb', true);
  });
});
