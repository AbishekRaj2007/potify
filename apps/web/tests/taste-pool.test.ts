import { describe, expect, it } from 'vitest';
import type { CatalogTrack } from '@swarmplay/core';
import { buildPool } from '@/lib/taste/pool';

const t = (n: number, title = `Song ${n}`): CatalogTrack => ({
  id: `id${n}`,
  title,
  artist: 'A',
  durationS: 1,
  infohash: n.toString(16).padStart(40, '0'),
  sha256: n.toString(16).padStart(64, '0'),
  sizeBytes: 1,
  format: 'aac',
  bitrateKbps: 1,
  license: 'CC0',
  status: 'active',
});

describe('buildPool', () => {
  it('lists each song once, from the first source that has it', () => {
    const pool = buildPool({
      mine: [],
      catalog: [t(1, 'from catalog')],
      nearby: [t(1, 'from nearby'), t(2)],
      publicTracks: [t(2, 'from public'), t(3)],
      sharers: {},
      onDevice: new Set(),
    });
    expect(pool.map((p) => [p.title, p.origin])).toEqual([
      ['from catalog', 'catalog'],
      ['Song 2', 'nearby'],
      ['Song 3', 'public'],
    ]);
  });

  it('carries the sharer count and marks what is already on the device', () => {
    const pool = buildPool({
      mine: [t(9)],
      catalog: [t(1), t(2)],
      nearby: [],
      publicTracks: [],
      sharers: { [t(1).infohash]: 3 },
      onDevice: new Set([t(2).infohash]),
    });
    const by = Object.fromEntries(pool.map((p) => [p.title, p]));
    expect(by['Song 1']).toMatchObject({ sharers: 3, onDevice: false });
    expect(by['Song 2']).toMatchObject({ sharers: 0, onDevice: true });
    expect(by['Song 9']).toMatchObject({ onDevice: true, origin: 'mine' }); // your own files play at once
  });
});
