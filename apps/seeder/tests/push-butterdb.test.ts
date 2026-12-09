import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { S3Client } from '@swarmplay/core';
import { parseButterConfig, pushTrack } from '../src/push-butterdb';
import type { SeedTrack } from '../src/seed-file';

/** In-memory stand-in for the bucket: HEAD/PUT by path. */
function fakeBucket() {
  const store = new Map<string, Uint8Array>();
  const puts: string[] = [];
  const f = (async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    if (init.method === 'PUT') {
      store.set(path, new Uint8Array(init.body as ArrayBuffer));
      puts.push(path);
      return new Response(null, { status: 200 });
    }
    const hit = store.get(path);
    return hit
      ? new Response(null, { status: 200, headers: { 'content-length': String(hit.length) } })
      : new Response(null, { status: 404 });
  }) as unknown as typeof fetch;
  return { store, puts, f };
}

const b = parseButterConfig({
  endpoint: 'http://127.0.0.1:9000',
  publicUrl: 'https://mac.example.ts.net/',
  bucket: 'swarmplay-music',
  accessKeyId: 'k',
  secretAccessKey: 's',
});

const track = (): SeedTrack => ({
  id: '1',
  slug: 't',
  title: 'T',
  artist: 'A',
  durationS: 1,
  format: 'aac',
  bitrateKbps: 128,
  license: 'CC0',
  licenseUrl: 'https://x',
  sourceUrl: 'https://x',
  file: 't.m4a',
  infohash: null,
  sha256: null,
  sizeBytes: null,
  torrentUrl: null,
  webSeedUrl: null,
});

/** An M4A container header (ftyp box) followed by filler, so the format check passes. */
const m4a = (filler: string) =>
  Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypM4A '), Buffer.from(filler)]);

describe('pushTrack', () => {
  it('refuses to upload bytes whose real format differs from the entry', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'push-'));
    const file = join(dir, 't.flac');
    writeFileSync(file, Buffer.from('RIFF\x24\0\0\0WAVEfmt ' + 'x'.repeat(100), 'latin1'));
    const bucket = fakeBucket();
    const s3 = new S3Client(
      { endpoint: b.endpoint, region: b.region, accessKeyId: 'k', secretAccessKey: 's' },
      { fetch: bucket.f },
    );
    await expect(pushTrack(s3, b, { ...track(), format: 'flac' }, file, [])).rejects.toThrow(
      /WAV, not flac/,
    );
    expect(bucket.puts).toHaveLength(0);
  });

  it('uploads audio + torrent, points the track at the public store, and skips on re-run', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'push-'));
    const file = join(dir, 't.m4a');
    writeFileSync(file, m4a('not really audio but bytes are bytes'.repeat(100)));
    const bucket = fakeBucket();
    const s3 = new S3Client(
      { endpoint: b.endpoint, region: b.region, accessKeyId: 'k', secretAccessKey: 's' },
      { fetch: bucket.f },
    );

    const t = track();
    const first = await pushTrack(s3, b, t, file, ['ws://localhost:8000']);
    expect(first.uploaded).toBe(true);
    expect(bucket.puts).toHaveLength(2);
    expect(t.webSeedUrl).toBe(`https://mac.example.ts.net/swarmplay-music/${t.sha256}.m4a`);
    expect(t.torrentUrl).toBe(`${t.webSeedUrl}.torrent`);
    expect(t.infohash).toMatch(/^[0-9a-f]{40}$/);

    const second = await pushTrack(s3, b, t, file, ['ws://localhost:8000']);
    expect(second.uploaded).toBe(false);
    expect(bucket.puts).toHaveLength(2);
  });

  it('refuses to change an existing infohash', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'push-'));
    const file = join(dir, 't.m4a');
    writeFileSync(file, m4a('abc'.repeat(1000)));
    const s3 = new S3Client(
      { endpoint: b.endpoint, region: b.region, accessKeyId: 'k', secretAccessKey: 's' },
      { fetch: fakeBucket().f },
    );
    const t = track();
    t.infohash = 'a'.repeat(40);
    await expect(pushTrack(s3, b, t, file, [])).rejects.toThrow(/infohash changed/);
  });
});

describe('parseButterConfig', () => {
  it('rejects a plain-http public address and missing fields', () => {
    expect(() => parseButterConfig({ ...b, publicUrl: 'http://example.com' })).toThrow(/https/);
    expect(() => parseButterConfig({})).toThrow(/missing/);
  });
});
