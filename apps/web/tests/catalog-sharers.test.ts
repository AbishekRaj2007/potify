import { beforeAll, describe, expect, it } from 'vitest';
import {
  generateChannelKeys,
  signManifest,
  type Manifest,
  type ManifestTrack,
} from '@swarmplay/core';
import { useCatalog } from '@/lib/catalog/store';

const song = (over: Partial<ManifestTrack> = {}): ManifestTrack => ({
  title: 'Shared Tone',
  artist: 'Artist',
  durationS: 120,
  infohash: 'ab'.repeat(20),
  sha256: 'cd'.repeat(32),
  sizeBytes: 1_000_000,
  format: 'aac',
  bitrateKbps: 128,
  license: 'CC0',
  licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
  sourceUrl: 'https://example.org/song',
  ...over,
});

const signedBy = (k: { publicKey: string; privateKey: string }, name: string, t: ManifestTrack[]) =>
  signManifest(
    {
      v: 1,
      channel: { name, publicKey: k.publicKey },
      seq: 1,
      updatedAt: '2026-01-01T00:00:00Z',
      tracks: t,
      blocked: [],
    } satisfies Manifest,
    k.privateKey,
  );

let alice: Awaited<ReturnType<typeof generateChannelKeys>>;
let bob: Awaited<ReturnType<typeof generateChannelKeys>>;
beforeAll(async () => {
  alice = await generateChannelKeys();
  bob = await generateChannelKeys();
});

describe('the same song shared by two people', () => {
  it('is one row with a sharer count of two', async () => {
    await useCatalog.getState().ingestNearby(await signedBy(alice, 'Alice', [song()]));
    expect(useCatalog.getState().sharers['ab'.repeat(20)]).toBe(1);

    await useCatalog.getState().ingestNearby(await signedBy(bob, 'Bob', [song({ title: 'Mine' })]));
    const s = useCatalog.getState();
    expect(s.nearbyTracks.filter((t) => t.infohash === 'ab'.repeat(20))).toHaveLength(1);
    expect(s.sharers['ab'.repeat(20)]).toBe(2);
  });

  it('drops back to one when a sharer is forgotten', async () => {
    await useCatalog.getState().forgetNearby(bob.publicKey);
    expect(useCatalog.getState().sharers['ab'.repeat(20)]).toBe(1);
  });
});
