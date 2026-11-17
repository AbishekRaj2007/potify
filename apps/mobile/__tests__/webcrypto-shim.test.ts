import { createHash, webcrypto } from 'node:crypto';
import {
  generateChannelKeys,
  sha256Hex,
  signManifest,
  verifyManifest,
  type Manifest,
  type ManifestTrack,
} from '@swarmplay/core';
import { installWebCryptoShim, subtleShim } from '../src/crypto/webcrypto-shim';

const track = (n: number): ManifestTrack => ({
  title: `Song ${n}`,
  artist: 'Artist',
  durationS: 120,
  infohash: n.toString(16).padStart(40, '0'),
  sha256: n.toString(16).padStart(64, '0'),
  sizeBytes: 1_000_000,
  format: 'flac',
  bitrateKbps: 900,
  license: 'CC-BY-4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
  sourceUrl: 'https://example.org/song',
});

/** Run `fn` with the phone's crypto (the shim) in place of Node's real Web Crypto. */
async function onPhone<T>(fn: () => Promise<T>): Promise<T> {
  const real = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  Object.defineProperty(globalThis, 'crypto', { value: {}, configurable: true, writable: true });
  installWebCryptoShim();
  try {
    return await fn();
  } finally {
    if (real) Object.defineProperty(globalThis, 'crypto', real);
  }
}

describe('Web Crypto shim (what Hermes lacks)', () => {
  let keys: { publicKey: string; privateKey: string };
  let other: { publicKey: string; privateKey: string };
  let signed: Awaited<ReturnType<typeof signManifest>>;

  beforeAll(async () => {
    // Signing happens on the publisher's computer, with real Web Crypto (Node), exactly as in production.
    if (!globalThis.crypto?.subtle)
      Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
    keys = await generateChannelKeys();
    other = await generateChannelKeys();
    const manifest: Manifest = {
      v: 1,
      channel: { name: 'Test', publicKey: keys.publicKey },
      seq: 1,
      updatedAt: '2026-11-17T00:00:00Z',
      tracks: [track(1), track(2)],
      blocked: [],
    };
    signed = await signManifest(manifest, keys.privateKey);
  });

  it('verifies a catalog signed by the real code', async () => {
    const r = await onPhone(() => verifyManifest(signed, keys.publicKey));
    expect(r.ok && r.value.tracks.map((t) => t.title)).toEqual(['Song 1', 'Song 2']);
  });

  it('rejects a tampered catalog', async () => {
    const tampered = JSON.parse(JSON.stringify(signed));
    tampered.manifest.tracks[0].title = 'Something else';
    const r = await onPhone(() => verifyManifest(tampered, keys.publicKey));
    expect(r.ok).toBe(false);
  });

  it('rejects a catalog under the wrong pinned key', async () => {
    const r = await onPhone(() => verifyManifest(signed, other.publicKey));
    expect(r.ok).toBe(false);
  });

  it('hashes audio exactly like Node (sha256)', async () => {
    const bytes = Uint8Array.from({ length: 70_000 }, (_, i) => (i * 31) & 255);
    const expected = createHash('sha256').update(bytes).digest('hex');
    expect(await onPhone(() => sha256Hex(bytes))).toBe(expected);
  });

  it('refuses everything it does not implement (no silent wrong answers)', async () => {
    await expect(subtleShim.digest('SHA-512', new Uint8Array(1))).rejects.toThrow(/not available/);
    await expect(subtleShim.sign()).rejects.toThrow(/not available/);
    await expect(
      subtleShim.importKey('pkcs8', new Uint8Array(48), { name: 'Ed25519' }, false, ['sign']),
    ).rejects.toThrow(/not available/);
  });

  it('never replaces a real Web Crypto', () => {
    const real = { subtle: { marker: true } };
    const target: { crypto?: unknown } = { crypto: real };
    installWebCryptoShim(target);
    expect(target.crypto).toBe(real);
  });

  it('AES-GCM (16-byte IV, as trystero uses) interoperates with real Web Crypto both ways', async () => {
    const keyBytes = Uint8Array.from({ length: 32 }, (_, i) => i * 7);
    const iv = Uint8Array.from({ length: 16 }, (_, i) => 255 - i);
    const msg = new TextEncoder().encode('{"sdp":"v=0 offer from a phone"}');
    const real = await webcrypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, [
      'encrypt',
      'decrypt',
    ]);
    const mine = await subtleShim.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, [
      'encrypt',
      'decrypt',
    ]);
    const byBrowser = new Uint8Array(
      await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv }, real, msg),
    );
    const byPhone = new Uint8Array(await subtleShim.encrypt({ name: 'AES-GCM', iv }, mine, msg));
    expect(Array.from(byPhone)).toEqual(Array.from(byBrowser));
    const opened = new Uint8Array(
      await subtleShim.decrypt({ name: 'AES-GCM', iv }, mine, byBrowser),
    );
    expect(new TextDecoder().decode(opened)).toBe('{"sdp":"v=0 offer from a phone"}');
    byBrowser[3] = (byBrowser[3] ?? 0) ^ 1; // tampered in transit
    await expect(subtleShim.decrypt({ name: 'AES-GCM', iv }, mine, byBrowser)).rejects.toThrow();
  });

  it('SHA-1 matches Node (trystero room topics)', async () => {
    const data = new TextEncoder().encode('Trystero:swarmplay:room');
    const expected = createHash('sha1').update(data).digest('hex');
    const got = Buffer.from(await subtleShim.digest('SHA-1', data)).toString('hex');
    expect(got).toBe(expected);
  });
});

describe('UTF-8 decoder stand-in', () => {
  it('decodes like TextDecoder, including emoji and broken bytes', () => {
    const { Utf8Decoder } = jest.requireActual(
      '../src/crypto/browser-stubs',
    ) as typeof import('../src/crypto/browser-stubs');
    const real = new TextDecoder();
    const mine = new Utf8Decoder();
    for (const s of ['plain', 'Café Zoë', 'ナイス', 'tone 🎵 ok']) {
      const b = new TextEncoder().encode(s);
      expect(mine.decode(b)).toBe(real.decode(b));
    }
    const broken = Uint8Array.from([0x61, 0xe2, 0x82]); // "a" then a cut-off 3-byte character
    expect(mine.decode(broken)).toBe(real.decode(broken));
  });
});
