import { generateChannelKeys, verifyManifest, type ManifestTrack } from '@swarmplay/core';
import { describe, expect, it } from 'vitest';
import {
  buildHostedExport,
  checkKeyPair,
  importedTrack,
  peerOnlyManifest,
} from '../src/lib/publisher/catalog-build';
import type { PubConfig, PubTrack } from '../src/lib/publisher/types';

const track = (n: number, over: Partial<ManifestTrack> = {}): ManifestTrack => ({
  title: `Song ${n}`,
  artist: 'Me',
  durationS: 60,
  infohash: String(n).repeat(40).slice(0, 40),
  sha256: String(n).repeat(64).slice(0, 64),
  sizeBytes: 1000,
  format: 'aac',
  bitrateKbps: 128,
  license: 'CC-BY-4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
  sourceUrl: 'https://example.org/me',
  ...over,
});
const pub = (t: ManifestTrack, over: Partial<PubTrack> = {}): PubTrack => ({
  track: t,
  hasFile: true,
  exported: false,
  ...over,
});
const config: PubConfig = {
  name: 'My channel',
  description: '',
  reportUrl: '',
  webSeedBase: 'https://site.example/audio/',
};

describe('publisher catalog building', () => {
  it('peer-only catalogs carry no URLs and verify under the key', async () => {
    const keys = await generateChannelKeys();
    const t = track(1, {
      webSeedUrl: 'https://x/a.m4a',
      mirrors: ['https://y/a.m4a'],
      torrentUrl: 'https://x/a.torrent',
    });
    const signed = await peerOnlyManifest(keys, 'Nearby', 3, [pub(t, { nearby: true })]);
    const v = await verifyManifest(signed, keys.publicKey);
    expect(v.ok).toBe(true);
    const sent = JSON.parse(JSON.stringify(signed)); // what peers receive
    expect(sent.manifest.tracks[0]).not.toHaveProperty('webSeedUrl');
    expect(sent.manifest.tracks[0]).not.toHaveProperty('mirrors');
    expect(sent.manifest.tracks[0]).not.toHaveProperty('torrentUrl');
    expect(signed.manifest.seq).toBe(3);
  });

  it('accepts a matching key pair and refuses a mismatched or malformed one', async () => {
    const a = await generateChannelKeys();
    const b = await generateChannelKeys();
    expect(await checkKeyPair(JSON.stringify(a))).toEqual({ ok: true, keys: a });
    expect(
      await checkKeyPair(JSON.stringify({ publicKey: a.publicKey, privateKey: b.privateKey })),
    ).toMatchObject({ ok: false, message: /does not match/ });
    expect(await checkKeyPair('{"publicKey":1}')).toMatchObject({ ok: false });
    expect(await checkKeyPair('not json')).toMatchObject({ ok: false });
  });

  it('exports a signed, self-checked catalog with the current hosting address', async () => {
    const keys = await generateChannelKeys();
    const packed: string[] = [];
    const out = await buildHostedExport({
      keys,
      config,
      blocked: [],
      lastSeq: 2_000_000_000,
      tracks: [
        pub(track(1)),
        pub(track(2), { exported: true }),
        pub(track(3), { nearby: true }), // not part of a hosted catalog
      ],
      includeAllAudio: false,
      loadFile: async () => new Uint8Array([1, 2, 3]),
      pack: async (_b, _s, _f, url) => {
        packed.push(url);
        return new Uint8Array([9]);
      },
      now: new Date('2026-01-01T00:00:00Z'),
    });
    expect(out.seq).toBe(2_000_000_001); // newer than anything published before
    const paths = out.files.map((f) => f.path);
    expect(paths.slice(0, 2)).toEqual(['catalog/default.json', 'catalog/channel.json']);
    expect(paths.filter((p) => p.startsWith('audio/'))).toEqual([`audio/${track(1).sha256}.m4a`]); // song 2 was exported before
    expect(packed).toEqual([
      `https://site.example/audio/${track(1).sha256}.m4a`,
      `https://site.example/audio/${track(2).sha256}.m4a`,
    ]);
    const signed = JSON.parse(String(out.files[0]?.data));
    const v = await verifyManifest(signed, keys.publicKey);
    expect(v.ok && v.value.tracks.map((t) => t.title)).toEqual(['Song 1', 'Song 2']);
    expect(v.ok && v.value.tracks[0]?.torrentUrl).toBe(
      `https://site.example/torrents/${track(1).sha256}.m4a.torrent`,
    );
  });

  it('refuses to export without a key, a name, a hosting address or a stored file', async () => {
    const keys = await generateChannelKeys();
    const base = {
      keys,
      config,
      blocked: [],
      lastSeq: 0,
      tracks: [pub(track(1))],
      includeAllAudio: false,
      loadFile: async () => new Uint8Array([1]),
      pack: async () => new Uint8Array([9]),
    };
    await expect(buildHostedExport({ ...base, keys: null })).rejects.toThrow(/key/);
    await expect(buildHostedExport({ ...base, config: { ...config, name: ' ' } })).rejects.toThrow(
      /name/,
    );
    await expect(
      buildHostedExport({ ...base, config: { ...config, webSeedBase: 'site/audio' } }),
    ).rejects.toThrow(/served from/);
    await expect(buildHostedExport({ ...base, loadFile: async () => undefined })).rejects.toThrow(
      /missing from this browser/,
    );
  });

  it('keeps signed mirrors when a published catalog is loaded back for editing', () => {
    const t = importedTrack({
      ...track(1),
      id: 'x',
      album: null,
      mirrors: ['https://m/a.m4a'],
      webSeedUrl: 'https://p/a.m4a',
      torrentUrl: null,
    } as never);
    expect(t).toMatchObject({ hasFile: false, exported: true });
    expect(t.track.mirrors).toEqual(['https://m/a.m4a']);
    expect(t.track.torrentUrl).toBeUndefined();
  });
});
