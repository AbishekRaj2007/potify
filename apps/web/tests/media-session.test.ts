import { describe, expect, it } from 'vitest';
import { artworkFor } from '@/lib/player/media-session';

describe('lock screen artwork', () => {
  it("uses the song's own cover first", () => {
    const a = artworkFor('blob:own', 'https://example.com/c.png');
    expect(a).toEqual([{ src: 'blob:own', sizes: '256x256', type: 'image/jpeg' }]);
  });

  it('falls back to the listed cover, then to the app icon', () => {
    expect(artworkFor(null, 'https://example.com/c.png').map((i) => i.src)).toEqual([
      'https://example.com/c.png',
      'https://example.com/c.png',
    ]);
    expect(artworkFor(null, null).map((i) => i.src)).toEqual([
      '/icons/icon-192.png',
      '/icons/icon-512.png',
    ]);
  });
});
