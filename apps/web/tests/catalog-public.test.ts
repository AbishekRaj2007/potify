import { beforeAll, describe, expect, it } from 'vitest';
import {
  PUBLIC_LIMITS,
  generateChannelKeys,
  signManifest,
  type Manifest,
  type ManifestTrack,
} from '@swarmplay/core';
import { useCatalog } from '@/lib/catalog/store';

const track = (n: number, over: Partial<ManifestTrack> = {}): ManifestTrack => ({
  title: `Song ${n}`,
  artist: 'Artist',
  durationS: 120,
  infohash: n.toString(16).padStart(40, '0'),
  sha256: n.toString(16).padStart(64, '0'),
  sizeBytes: 1_000_000,
  format: 'aac',
  bitrateKbps: 128,
  license: 'CC0',
  licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
  sourceUrl: 'https://example.org/song',
  ...over,
});

let keys: { publicKey: string; privateKey: string };
const signed = (tracks: ManifestTrack[], seq = 1, k = keys) =>
  signManifest(
    {
      v: 1,
      channel: { name: 'Stranger', publicKey: k.publicKey },
      seq,
      updatedAt: '2026-01-01T00:00:00Z',
      tracks,
      blocked: [],
    } satisfies Manifest,
    k.privateKey,
  );

beforeAll(async () => {
  keys = await generateChannelKeys();
});

describe('public swarm catalogs', () => {
  it('go to their own list, labelled public, and cannot block anything', async () => {
    const r = await useCatalog.getState().ingestPublic(await signed([track(1), track(2)]));
    expect(r).toEqual({ ok: true, changed: true });
    const s = useCatalog.getState();
    expect(s.publicTracks.map((t) => t.title)).toEqual(['Song 1', 'Song 2']);
    expect(s.nearbyTracks).toHaveLength(0);
    expect(s.tracks).toHaveLength(0);
    expect(s.channels.find((c) => c.publicKey === keys.publicKey)?.public).toBe(true);
  });

  it('refuse a catalog over the stranger limit, and a rollback to an older version', async () => {
    const other = await generateChannelKeys();
    const big = Array.from({ length: PUBLIC_LIMITS.maxTracksPerChannel + 1 }, (_, i) =>
      track(1000 + i),
    );
    expect((await useCatalog.getState().ingestPublic(await signed(big, 1, other))).ok).toBe(false);
    const k = await generateChannelKeys();
    await useCatalog.getState().ingestPublic(await signed([track(50)], 5, k));
    const old = await useCatalog.getState().ingestPublic(await signed([track(51)], 3, k));
    expect(old).toEqual({ ok: true, changed: false });
  });

  it('reject a tampered catalog and drop a song that has no license or source', async () => {
    const k = await generateChannelKeys();
    const good = await signed([track(70)], 1, k);
    const tampered = { ...good, manifest: { ...good.manifest, seq: 9 } };
    expect((await useCatalog.getState().ingestPublic(tampered)).ok).toBe(false);
    const unlicensed = await signed([track(71, { license: '', sourceUrl: '' })], 1, k);
    await useCatalog.getState().ingestPublic(unlicensed); // the catalog is intact, but that entry is dropped
    expect(useCatalog.getState().publicTracks.some((t) => t.title === 'Song 71')).toBe(false);
  });

  it('a catalog from your own network outranks the same publisher heard from the public', async () => {
    const k = await generateChannelKeys();
    await useCatalog.getState().ingestNearby(await signed([track(80)], 1, k));
    const r = await useCatalog.getState().ingestPublic(await signed([track(80)], 2, k));
    expect(r.ok).toBe(false);
    expect(useCatalog.getState().channels.find((c) => c.publicKey === k.publicKey)?.public).toBe(
      undefined,
    );
  });
});
