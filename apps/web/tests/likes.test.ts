import { beforeEach, describe, expect, it } from 'vitest';
import type { CatalogTrack } from '@swarmplay/core';
import { idbAll } from '@/lib/p2p/idb';
import { likedTracks, useLikes } from '@/lib/taste/likes';

const track = (n: number): CatalogTrack => ({
  id: `id${n}`,
  title: `Song ${n}`,
  artist: 'Artist',
  durationS: 100,
  infohash: n.toString(16).padStart(40, '0'),
  sha256: n.toString(16).padStart(64, '0'),
  sizeBytes: 1,
  format: 'aac',
  bitrateKbps: 128,
  license: 'CC0',
  status: 'active',
});

describe('likes', () => {
  beforeEach(() => useLikes.setState({ loaded: false, likes: {} }));

  it('hearts and un-hearts a song, and says which it ended up as', async () => {
    expect(await useLikes.getState().toggle(track(1))).toBe(true);
    expect(useLikes.getState().likes[track(1).infohash]?.track.title).toBe('Song 1');
    expect(await useLikes.getState().toggle(track(1))).toBe(false);
    expect(useLikes.getState().likes[track(1).infohash]).toBeUndefined();
  });

  it('keeps likes across a reload (they are stored on the device)', async () => {
    await useLikes.getState().toggle(track(2));
    useLikes.setState({ loaded: false, likes: {} }); // a fresh page
    await useLikes.getState().load();
    expect(Object.keys(useLikes.getState().likes)).toContain(track(2).infohash);
  });

  it('removes the stored row when un-hearted', async () => {
    await useLikes.getState().toggle(track(3));
    await useLikes.getState().toggle(track(3));
    const rows = await idbAll<{ track: CatalogTrack }>('likes');
    expect(rows.some((r) => r.track.infohash === track(3).infohash)).toBe(false);
  });

  it('lists the newest like first', () => {
    const t1 = { at: 1, track: track(4) };
    const t2 = { at: 2, track: track(5) };
    expect(
      likedTracks({ [track(4).infohash]: t1, [track(5).infohash]: t2 }).map((t) => t.title),
    ).toEqual(['Song 5', 'Song 4']);
  });
});
