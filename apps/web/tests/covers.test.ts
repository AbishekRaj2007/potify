import { beforeAll, describe, expect, it, vi } from 'vitest';
import { getCoverUrl, hasCover, putCover } from '@/lib/music/covers';

describe('covers store', () => {
  beforeAll(() => {
    // the test environment has no object URLs: a tiny stand-in that remembers what it was given
    const made: Blob[] = [];
    vi.stubGlobal('URL', {
      createObjectURL: (b: Blob) => `blob:test/${made.push(b) - 1}`,
      revokeObjectURL: () => undefined,
    });
    vi.stubGlobal('window', { dispatchEvent: () => true });
    vi.stubGlobal('CustomEvent', class {});
  });

  it('has nothing for an unknown seed, then returns what was saved', async () => {
    expect(await hasCover('seed-a')).toBe(false);
    expect(await getCoverUrl('seed-a')).toBeNull();
    await putCover('seed-a', Uint8Array.from([0xff, 0xd8, 0xff, 1, 2, 3]));
    expect(await hasCover('seed-a')).toBe(true);
    expect(await getCoverUrl('seed-a')).toMatch(/^blob:test\//);
  });

  it('a second cover for the same seed replaces the first', async () => {
    await putCover('seed-b', Uint8Array.from([1]));
    const first = await getCoverUrl('seed-b');
    await putCover('seed-b', Uint8Array.from([2]));
    expect(await getCoverUrl('seed-b')).not.toBe(first);
  });
});
