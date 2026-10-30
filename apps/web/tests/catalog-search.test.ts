import { describe, expect, it } from 'vitest';
import type { CatalogTrack } from '@swarmplay/core';
import { searchTracks } from '@/lib/catalog/search';

const t = (title: string, artist: string, album: string | null = null): CatalogTrack => ({
  id: title,
  title,
  artist,
  album,
  durationS: 1,
  infohash: 'a'.repeat(40),
  sha256: 'b'.repeat(64),
  sizeBytes: 1,
  format: 'aac',
  bitrateKbps: 128,
  license: 'CC0',
  status: 'active',
});
const lib = [
  t('Slow Orbit', 'Lyra'),
  t('Orbit Lights', 'Nova', 'Night'),
  t('Quiet Harbor', 'Orbital Band'),
  t('Glass', 'Lyra'),
];

describe('local catalog search', () => {
  it('returns everything for an empty query', () =>
    expect(searchTracks(lib, '  ')).toHaveLength(4));
  it('requires every word and matches title, artist and album, case-insensitively', () => {
    expect(searchTracks(lib, 'ORBIT').map((x) => x.title)).toEqual([
      'Orbit Lights',
      'Slow Orbit',
      'Quiet Harbor',
    ]);
    expect(searchTracks(lib, 'lyra glass').map((x) => x.title)).toEqual(['Glass']);
    expect(searchTracks(lib, 'night').map((x) => x.title)).toEqual(['Orbit Lights']);
    expect(searchTracks(lib, 'nothing here')).toEqual([]);
  });
  it('ranks title-prefix matches first', () =>
    expect(searchTracks(lib, 'orbit')[0]?.title).toBe('Orbit Lights'));
});
