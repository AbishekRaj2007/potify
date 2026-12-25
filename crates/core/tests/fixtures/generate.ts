/**
 * Writes manifest.json: what the TypeScript core produces for fixed input, so the Rust tests can compare.
 * Run from the repository root after a change to packages/core/src/manifest.ts:
 *   pnpm --filter @swarmplay/seeder exec tsx ../../crates/core/tests/fixtures/generate.ts
 */
import { writeFileSync } from 'node:fs';
import {
  b64urlEncode,
  canonicalJson,
  signManifest,
  verifyManifest,
  type Manifest,
} from '../../../../packages/core/src/index';

// A test-only key made from the bytes 0, 1, 2 ... 31. It is public on purpose and signs nothing real.
const seed = Uint8Array.from({ length: 32 }, (_, i) => i);
const pkcs8 = Uint8Array.from([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
  ...seed,
]);
const publicKey = 'A6EHv_POEL4dcN0Y50vAmWfk1jCbpQ1fHdyGZBJVMbg';

const track = (n: number, over: Record<string, unknown> = {}) => ({
  title: `Song ${n}`,
  artist: 'Zoë \u{1F3B5} & Co',
  durationS: 120.4,
  infohash: n.toString(16).padStart(40, '0'),
  sha256: n.toString(16).padStart(64, '0'),
  sizeBytes: 1_000_000,
  format: 'flac',
  bitrateKbps: 912.5,
  license: 'CC-BY-4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
  sourceUrl: 'https://example.org/song?a=1&b=é',
  ...over,
});

const manifest = {
  v: 1,
  channel: { name: 'Fixture  channel', publicKey, reportUrl: 'mailto:a@b.example' },
  seq: 1_766_000_000,
  updatedAt: '2026-01-01T00:00:00Z',
  tracks: [
    track(1, { album: 'A "quoted"\n album', loudnessLufs: -9.04, webSeedUrl: 'https://a.example/1' }),
    track(2, { mirrors: ['https://b.example/2', 'https://c.example/2'] }),
    track(3, { license: 'All-Rights-Reserved' }),
    track(4),
    track(1, { title: 'same infohash' }),
    track(5, { sizeBytes: 1.5 }),
    track(6, { sourceUrl: 'self:own-work', torrentUrl: 'file:///etc/passwd' }),
  ],
  blocked: [track(4).sha256.toUpperCase(), 'junk'],
} as unknown as Manifest;

const values = [
  { b: 1, a: [2, { d: 1, c: null }] },
  [0, -0, 1.5, 0.1, 1e21, 1e-7, 123456789012345680000, -9.5, 5e-324, 1.7976931348623157e308],
  { '\u{1F600}': 1, '\uFB33': 2, é: 3, z: 4, Z: 5, '': 6, '10': 7, '9': 8 }, // UTF-16 key order
  'tab\t quote" back\\slash \u0001 \u007f \u2028 / é \u{1F600}',
  [true, false, null, {}, []],
];

async function main(): Promise<void> {
  const signed = await signManifest(manifest, b64urlEncode(pkcs8));
  const result = await verifyManifest(JSON.parse(JSON.stringify(signed)), publicKey);
  if (!result.ok) throw new Error(result.error.message);
  const { tracks, blocked, warnings, manifest: clean } = result.value;
  const out = {
    canonical: values.map((value) => ({ value, text: canonicalJson(value) })),
    privateKey: b64urlEncode(pkcs8),
    publicKey,
    signed,
    verified: { tracks, blocked: [...blocked], warnings, manifest: clean },
  };
  writeFileSync(new URL('manifest.json', import.meta.url), JSON.stringify(out, null, 1) + '\n');
}

void main();
