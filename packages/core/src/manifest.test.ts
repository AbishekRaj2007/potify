import { beforeAll, describe, expect, it } from 'vitest';
import {
  b64urlDecode,
  b64urlEncode,
  canonicalJson,
  generateChannelKeys,
  signManifest,
  verifyManifest,
  webSeedUrls,
  MAX_MIRRORS,
  type Manifest,
  type ManifestTrack,
} from './manifest';
import { SELF_SOURCE } from './licenses';

const track = (n: number, over: Partial<ManifestTrack> = {}): ManifestTrack => ({
  title: `Song ${n}`,
  artist: 'Artist',
  durationS: 120,
  infohash: n.toString(16).padStart(40, '0'),
  sha256: n.toString(16).padStart(64, '0'),
  sizeBytes: 1_000_000,
  format: 'aac',
  bitrateKbps: 128,
  license: 'CC-BY-4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
  sourceUrl: 'https://example.org/song',
  ...over,
});

let keys: { publicKey: string; privateKey: string };
let other: { publicKey: string; privateKey: string };
const manifest = (tracks: ManifestTrack[], blocked: string[] = [], seq = 1): Manifest => ({
  v: 1,
  channel: { name: 'Test', publicKey: keys.publicKey },
  seq,
  updatedAt: '2026-01-01T00:00:00Z',
  tracks,
  blocked,
});

beforeAll(async () => {
  keys = await generateChannelKeys();
  other = await generateChannelKeys();
});

describe('canonical JSON + base64url', () => {
  it('is independent of key order and drops undefined', () => {
    expect(canonicalJson({ b: 1, a: [2, { d: 1, c: undefined }] })).toBe(
      canonicalJson({ a: [2, { c: undefined, d: 1 }], b: 1 }),
    );
    expect(canonicalJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
  });
  it('round-trips bytes', () => {
    const b = Uint8Array.from([0, 250, 251, 252, 253, 254, 255, 1]);
    expect(Array.from(b64urlDecode(b64urlEncode(b)))).toEqual(Array.from(b));
  });
});

describe('verifyManifest', () => {
  it('accepts a correctly signed manifest and exposes tracks keyed by infohash', async () => {
    const signed = await signManifest(manifest([track(1), track(2)]), keys.privateKey);
    const r = await verifyManifest(JSON.parse(JSON.stringify(signed)), keys.publicKey);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.tracks.map((t) => t.id)).toEqual([track(1).infohash, track(2).infohash]);
      expect(r.value.tracks[0]).toMatchObject({ status: 'active', license: 'CC-BY-4.0' });
    }
  });

  it('rejects any tampering with the signed content', async () => {
    const signed = await signManifest(manifest([track(1)]), keys.privateKey);
    const evil = JSON.parse(JSON.stringify(signed));
    evil.manifest.tracks[0].license = 'CC0';
    const r = await verifyManifest(evil, keys.publicKey);
    expect(r).toMatchObject({ ok: false, error: { code: 'bad-signature' } });
    const evil2 = JSON.parse(JSON.stringify(signed));
    evil2.manifest.blocked = [];
    evil2.manifest.tracks.push(track(9));
    expect((await verifyManifest(evil2, keys.publicKey)).ok).toBe(false);
  });

  it('rejects a manifest signed by a different key, even if it claims the pinned key', async () => {
    const forged = await signManifest(manifest([track(1)]), other.privateKey); // claims keys.publicKey inside
    expect(await verifyManifest(forged, keys.publicKey)).toMatchObject({
      ok: false,
      error: { code: 'bad-signature' },
    });
    const honest = await signManifest(
      { ...manifest([track(1)]), channel: { name: 'x', publicKey: other.publicKey } },
      other.privateKey,
    );
    expect(await verifyManifest(honest, keys.publicKey)).toMatchObject({
      ok: false,
      error: { code: 'wrong-key' },
    });
  });

  it('rejects junk without throwing', async () => {
    for (const junk of [
      null,
      5,
      'x',
      {},
      { manifest: {}, signature: 1 },
      { manifest: { v: 2, channel: {} }, signature: 'a' },
    ]) {
      const r = await verifyManifest(junk, keys.publicKey);
      expect(r.ok).toBe(false);
    }
  });

  it('drops entries without a valid license, source, hashes or http(s) urls (hard rule 1)', async () => {
    const bad = [
      track(1, { license: 'All-Rights-Reserved' }),
      track(2, { licenseUrl: 'javascript:alert(1)' }),
      track(3, { sourceUrl: '' }),
      track(4, { infohash: 'xyz' }),
      track(5, { sizeBytes: -1 }),
      track(6),
    ];
    const signed = await signManifest(manifest(bad), keys.privateKey);
    const r = await verifyManifest(signed, keys.publicKey);
    expect(r.ok && r.value.tracks.map((t) => t.title)).toEqual(['Song 6']);
    expect(r.ok && r.value.warnings).toHaveLength(5);
  });

  it('accepts every shared format (including hi-res FLAC bitrates) and drops unknown ones', async () => {
    const signed = await signManifest(
      manifest([
        track(1, { format: 'flac', bitrateKbps: 2800 }),
        track(2, { format: 'mp3', bitrateKbps: 320 }),
        track(3, { format: 'aac' }),
        track(4, { format: 'wav' as ManifestTrack['format'] }),
      ]),
      keys.privateKey,
    );
    const r = await verifyManifest(signed, keys.publicKey);
    expect(r.ok && r.value.tracks.map((t) => t.format)).toEqual(['flac', 'mp3', 'aac']);
    expect(r.ok && r.value.warnings).toHaveLength(1);
  });

  it('strips unsafe optional urls rather than trusting them', async () => {
    const signed = await signManifest(
      manifest([
        track(1, { webSeedUrl: 'file:///etc/passwd', torrentUrl: 'https://ok.example/a.torrent' }),
      ]),
      keys.privateKey,
    );
    const r = await verifyManifest(signed, keys.publicKey);
    expect(r.ok && r.value.tracks[0]).toMatchObject({
      webSeedUrl: null,
      torrentUrl: 'https://ok.example/a.torrent',
    });
  });

  it('applies the blocklist: blocked hashes never appear, and are exposed to the client', async () => {
    const signed = await signManifest(
      manifest([track(1), track(2)], [track(2).sha256.toUpperCase()]),
      keys.privateKey,
    );
    const r = await verifyManifest(signed, keys.publicKey);
    expect(r.ok && r.value.tracks.map((t) => t.title)).toEqual(['Song 1']);
    expect(r.ok && r.value.blocked.has(track(2).sha256)).toBe(true);
  });

  it('removes duplicate infohashes', async () => {
    const signed = await signManifest(
      manifest([track(1), track(1, { title: 'dup' })]),
      keys.privateKey,
    );
    const r = await verifyManifest(signed, keys.publicKey);
    expect(r.ok && r.value.tracks).toHaveLength(1);
  });

  describe('source of a song', () => {
    const ok = async (sourceUrl: string) => {
      const signed = await signManifest(manifest([track(1, { sourceUrl })]), keys.privateKey);
      const r = await verifyManifest(signed, keys.publicKey);
      return r.ok && r.value.tracks.length === 1;
    };
    it('accepts an http(s) link or the fixed own-work marker', async () => {
      expect(await ok('https://example.org/song')).toBe(true);
      expect(await ok(SELF_SOURCE)).toBe(true);
    });
    it('drops entries whose source is anything else (other schemes, near-miss markers, empty)', async () => {
      for (const bad of [
        'javascript:alert(1)',
        'self:other',
        'self:own-work ',
        'data:text/html,x',
        '',
      ]) {
        expect(await ok(bad), bad).toBe(false);
      }
    });
  });

  describe('mirrors (several web sources per song)', () => {
    const verifyOne = async (over: Partial<ManifestTrack> | Record<string, unknown>) => {
      const signed = await signManifest(
        manifest([track(1, over as Partial<ManifestTrack>)]),
        keys.privateKey,
      );
      return verifyManifest(JSON.parse(JSON.stringify(signed)), keys.publicKey);
    };

    it('keeps a valid, signed list of mirrors in order', async () => {
      const r = await verifyOne({
        webSeedUrl: 'https://a.example/s.m4a',
        mirrors: ['https://b.example/s.m4a', 'https://c.example/s.m4a'],
      });
      expect(r.ok && r.value.tracks[0]?.mirrors).toEqual([
        'https://b.example/s.m4a',
        'https://c.example/s.m4a',
      ]);
    });

    it('treats a catalog without mirrors exactly as before', async () => {
      const r = await verifyOne({ webSeedUrl: 'https://a.example/s.m4a' });
      expect(r.ok && r.value.tracks[0]).not.toHaveProperty('mirrors');
    });

    it('rejects a mirror list that was changed after signing', async () => {
      const signed = await signManifest(
        manifest([track(1, { mirrors: ['https://b.example/s.m4a'] })]),
        keys.privateKey,
      );
      const evil = JSON.parse(JSON.stringify(signed));
      evil.manifest.tracks[0].mirrors = ['https://evil.example/s.m4a'];
      expect(await verifyManifest(evil, keys.publicKey)).toMatchObject({
        ok: false,
        error: { code: 'bad-signature' },
      });
    });

    it('drops an entry whose mirror list is malformed', async () => {
      const tooMany = Array.from({ length: MAX_MIRRORS + 1 }, (_, i) => `https://m${i}.example/s`);
      for (const mirrors of [
        'https://b.example/s.m4a',
        ['javascript:alert(1)'],
        ['https://ok.example/s', 'file:///etc/passwd'],
        [`https://x.example/${'a'.repeat(2100)}`],
        tooMany,
      ]) {
        const r = await verifyOne({ mirrors });
        expect(r.ok && r.value.tracks, JSON.stringify(mirrors).slice(0, 60)).toHaveLength(0);
        expect(r.ok && r.value.warnings[0]).toMatch(/mirror/);
      }
    });

    it('webSeedUrls lists the primary first, then mirrors, without duplicates', () => {
      expect(
        webSeedUrls({
          webSeedUrl: 'https://a.example/s',
          mirrors: ['https://b.example/s', 'https://a.example/s', 'ftp://c.example/s'],
        }),
      ).toEqual(['https://a.example/s', 'https://b.example/s']);
      expect(webSeedUrls({ webSeedUrl: null, mirrors: ['https://b.example/s'] })).toEqual([
        'https://b.example/s',
      ]);
      expect(webSeedUrls({})).toEqual([]);
    });
  });

  describe('loudness (signed, optional)', () => {
    const verifyOne = async (over: Record<string, unknown>) => {
      const signed = await signManifest(
        manifest([track(1, over as Partial<ManifestTrack>)]),
        keys.privateKey,
      );
      return verifyManifest(JSON.parse(JSON.stringify(signed)), keys.publicKey);
    };

    it('keeps a measured loudness, rounded to 0.1', async () => {
      const r = await verifyOne({ loudnessLufs: -9.04 });
      expect(r.ok && r.value.tracks[0]?.loudnessLufs).toBe(-9);
    });

    it('treats a catalog without loudness exactly as before', async () => {
      const r = await verifyOne({});
      expect(r.ok && r.value.tracks[0]).not.toHaveProperty('loudnessLufs');
    });

    it('rejects a loudness that was changed after signing', async () => {
      const signed = await signManifest(
        manifest([track(1, { loudnessLufs: -14 })]),
        keys.privateKey,
      );
      const evil = JSON.parse(JSON.stringify(signed));
      evil.manifest.tracks[0].loudnessLufs = -70; // would make the player turn it all the way down... or up
      expect(await verifyManifest(evil, keys.publicKey)).toMatchObject({
        ok: false,
        error: { code: 'bad-signature' },
      });
    });

    it('drops an entry whose loudness is not a possible measurement', async () => {
      for (const loudnessLufs of [5, -71, 'loud', null]) {
        const r = await verifyOne({ loudnessLufs });
        expect(r.ok && r.value.tracks, String(loudnessLufs)).toHaveLength(0);
        expect(r.ok && r.value.warnings[0]).toMatch(/loudness/);
      }
    });
  });
});
