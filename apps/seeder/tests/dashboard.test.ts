import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { S3Client, sha256Hex } from '@swarmplay/core';
import { addSong, blockSong, validateNewSong, type DashCtx } from '../src/dashboard/actions';
import { cookieValue, hostAllowed, originAllowed, tokenOk } from '../src/dashboard/guard';
import { checkHealth, reached } from '../src/dashboard/health';
import { joinSongs } from '../src/dashboard/songs';
import { setMirrors } from '../src/dashboard/mirrors';
import { parseButterConfig } from '../src/push-butterdb';
import type { SeedTrack } from '../src/seed-file';

describe('guard', () => {
  it('accepts only loopback hosts on our port', () => {
    expect(hostAllowed('127.0.0.1:3200', 3200)).toBe(true);
    expect(hostAllowed('localhost:3200', 3200)).toBe(true);
    expect(hostAllowed('evil.example:3200', 3200)).toBe(false);
    expect(hostAllowed('127.0.0.1:9999', 3200)).toBe(false);
    expect(hostAllowed(undefined, 3200)).toBe(false);
  });
  it('rejects a foreign Origin', () => {
    expect(originAllowed(undefined, 3200)).toBe(true);
    expect(originAllowed('http://127.0.0.1:3200', 3200)).toBe(true);
    expect(originAllowed('https://evil.example', 3200)).toBe(false);
  });
  it('checks the token and reads cookies', () => {
    expect(tokenOk('abc', 'abc')).toBe(true);
    expect(tokenOk('abd', 'abc')).toBe(false);
    expect(tokenOk(undefined, 'abc')).toBe(false);
    expect(cookieValue('a=1; swarmplay_dash=tok', 'swarmplay_dash')).toBe('tok');
    expect(cookieValue(undefined, 'x')).toBeUndefined();
  });
});

const sha = (c: string) => c.repeat(64);
const track = (over: Partial<SeedTrack>): SeedTrack => ({
  id: '1',
  slug: 's',
  title: 'T',
  artist: 'A',
  durationS: 1,
  format: 'aac',
  bitrateKbps: 128,
  license: 'CC0',
  licenseUrl: 'https://x',
  sourceUrl: 'https://x',
  file: 'f.m4a',
  infohash: null,
  sha256: null,
  sizeBytes: null,
  torrentUrl: null,
  webSeedUrl: null,
  ...over,
});

describe('joinSongs', () => {
  it('labels published, uploaded, not-uploaded, orphan and blocked', () => {
    const rows = joinSongs({
      objects: [
        { key: `${sha('a')}.m4a`, size: 10 },
        { key: `${sha('a')}.m4a.torrent`, size: 1 },
        { key: `${sha('b')}.m4a`, size: 20 },
        { key: `${sha('c')}.m4a`, size: 30 },
        { key: `${sha('d')}.m4a`, size: 40 },
      ],
      seed: [
        track({ slug: 'p', sha256: sha('a'), loudnessLufs: -14.2 }),
        track({ slug: 'u', sha256: sha('b') }),
        track({ slug: 'n', sha256: sha('e') }),
        track({ slug: 'x', sha256: sha('d') }),
      ],
      catalogHashes: new Set([sha('a')]),
      blocked: new Set([sha('d')]),
      publicBase: 'https://h/b',
    });
    const by = Object.fromEntries(rows.map((r) => [r.sha256, r]));
    expect(by[sha('a')]).toMatchObject({
      state: 'published',
      hasTorrent: true,
      url: `https://h/b/${sha('a')}.m4a`,
      loudnessLufs: -14.2,
    });
    expect(by[sha('b')]).toMatchObject({ state: 'uploaded', loudnessLufs: null });
    expect(by[sha('e')]).toMatchObject({ state: 'not-uploaded', url: null });
    expect(by[sha('c')]?.state).toBe('orphan');
    expect(by[sha('d')]?.state).toBe('blocked');
  });
});

/** Fake bucket + temp project folders. */
function setup() {
  const store = new Map<string, Uint8Array>();
  const f = (async (url: string, init: RequestInit) => {
    const u = new URL(url);
    const path = decodeURIComponent(u.pathname);
    if (init.method === 'PUT') {
      store.set(path, new Uint8Array(init.body as ArrayBuffer));
      return new Response(null, { status: 200 });
    }
    if (init.method === 'DELETE') {
      store.delete(path);
      return new Response(null, { status: 204 });
    }
    if (init.method === 'GET') {
      const xml = [...store]
        .map(
          ([k, v]) =>
            `<Contents><Key>${k.replace('/songs/', '')}</Key><Size>${v.length}</Size></Contents>`,
        )
        .join('');
      return new Response(`<R>${xml}</R>`);
    }
    const hit = store.get(path);
    return hit
      ? new Response(null, { headers: { 'content-length': String(hit.length) } })
      : new Response(null, { status: 404 });
  }) as unknown as typeof fetch;
  const dir = mkdtempSync(join(tmpdir(), 'dash-'));
  const b = parseButterConfig({
    endpoint: 'http://127.0.0.1:9000',
    publicUrl: 'https://h.ts.net',
    bucket: 'songs',
    accessKeyId: 'k',
    secretAccessKey: 's',
  });
  let signed = 0;
  const ctx: DashCtx = {
    s3: new S3Client(
      { endpoint: b.endpoint, region: b.region, accessKeyId: 'k', secretAccessKey: 's' },
      { fetch: f },
    ),
    b,
    seedJson: join(dir, 'seed.json'),
    audioDir: join(dir, 'audio'),
    repoRoot: dir,
    blockedFile: join(dir, 'blocked.json'),
    trackers: ['ws://localhost:8000'],
    sign: async () => {
      signed++;
      return { tracks: 0, blocked: 0 };
    },
  };
  return { ctx, store, dir, signedCount: () => signed };
}

/** Bytes that really are an M4A container (ftyp box) followed by filler, so the format check passes. */
const m4a = (filler: string) =>
  new Uint8Array(
    Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypM4A '), Buffer.from(filler)]),
  );

const meta = {
  fileName: 'song.m4a',
  title: 'Song',
  artist: 'Band',
  durationS: 30,
  bitrateKbps: 128,
  license: 'CC-BY-4.0',
  sourceUrl: 'https://example.org/song',
};

describe('validateNewSong', () => {
  it('rejects missing license/source, bad extension and non-allowed licenses', () => {
    expect(() => validateNewSong({ ...meta, sourceUrl: '' })).toThrow(/own work/);
    expect(() => validateNewSong({ ...meta, sourceUrl: 'ftp://x/y' })).toThrow(/http/);
    expect(() => validateNewSong({ ...meta, license: 'All rights reserved' })).toThrow(
      /License must be/,
    );
    expect(() => validateNewSong({ ...meta, fileName: 'a.wav' })).toThrow(/m4a/);
    expect(() => validateNewSong({ ...meta, license: 'artist-granted' })).toThrow(/license link/);
    expect(validateNewSong(meta).licenseUrl).toMatch(/creativecommons/);
  });
});

describe('optional source link', () => {
  it('records the own-work marker only when the publisher confirms it', async () => {
    expect(validateNewSong({ ...meta, sourceUrl: '', ownWork: true }).sourceUrl).toBe(
      'self:own-work',
    );
    expect(validateNewSong({ ...meta, sourceUrl: undefined, ownWork: true }).sourceUrl).toBe(
      'self:own-work',
    );
    // A real link always wins over the checkbox.
    expect(validateNewSong({ ...meta, ownWork: true }).sourceUrl).toBe('https://example.org/song');
    const { ctx } = setup();
    await addSong(ctx, { ...meta, sourceUrl: '', ownWork: true }, m4a('mine '.repeat(400)));
    expect(JSON.parse(readFileSync(ctx.seedJson, 'utf8')).tracks[0].sourceUrl).toBe(
      'self:own-work',
    );
  });
});

describe('addSong / blockSong', () => {
  it('stores the song, writes seed.json, signs once, and refuses duplicates', async () => {
    const { ctx, store, signedCount } = setup();
    const bytes = m4a('audio bytes '.repeat(500));
    const out = await addSong(ctx, meta, bytes);
    expect(out.sha256).toBe(await sha256Hex(bytes));
    expect([...store.keys()].some((k) => k.endsWith(`${out.sha256}.m4a`))).toBe(true);
    expect([...store.keys()].some((k) => k.endsWith(`${out.sha256}.m4a.torrent`))).toBe(true);
    const seed = JSON.parse(readFileSync(ctx.seedJson, 'utf8'));
    expect(seed.tracks[0]).toMatchObject({
      slug: 'band-song',
      license: 'CC-BY-4.0',
      sha256: out.sha256,
    });
    expect(signedCount()).toBe(1);
    await expect(addSong(ctx, meta, bytes)).rejects.toThrow(/already in the catalog/);
  });

  it('records the measured loudness in seed.json when a measurer is available', async () => {
    const { ctx } = setup();
    const measured: string[] = [];
    ctx.measureLoudness = async (file) => {
      measured.push(file);
      return -11.4;
    };
    await addSong(ctx, meta, m4a('loud song '.repeat(500)));
    const seed = JSON.parse(readFileSync(ctx.seedJson, 'utf8'));
    expect(measured).toHaveLength(1);
    expect(seed.tracks[0].loudnessLufs).toBe(-11.4);
  });

  it('refuses a file whose bytes are not the format its name claims, before storing anything', async () => {
    const { ctx, store } = setup();
    const wav = new Uint8Array(Buffer.from('RIFF\x24\0\0\0WAVEfmt ' + 'x'.repeat(200), 'latin1'));
    await expect(addSong(ctx, { ...meta, fileName: 'song.flac' }, wav)).rejects.toThrow(
      /WAV, not flac/,
    );
    await expect(addSong(ctx, meta, new Uint8Array(Buffer.from('not audio')))).rejects.toThrow(
      /not a recognised audio format/,
    );
    expect(store.size).toBe(0);
  });

  it('never stores a file whose hash is blocked, and nothing is uploaded', async () => {
    const { ctx, store } = setup();
    const bytes = m4a('blocked content'.repeat(100));
    writeFileSync(ctx.blockedFile, JSON.stringify([await sha256Hex(bytes)]));
    await expect(addSong(ctx, meta, bytes)).rejects.toThrow(/blocklist/);
    expect(store.size).toBe(0);
  });

  it('blocks a hash, re-signs, and optionally deletes the stored files', async () => {
    const { ctx, store, signedCount } = setup();
    const bytes = m4a('to remove '.repeat(500));
    const { sha256 } = await addSong(ctx, meta, bytes);
    const out = await blockSong(ctx, sha256, true);
    expect(out.deleted).toHaveLength(2);
    expect(store.size).toBe(0);
    expect(JSON.parse(readFileSync(ctx.blockedFile, 'utf8'))).toEqual([sha256]);
    expect(signedCount()).toBe(2);
    await expect(blockSong(ctx, 'nope', false)).rejects.toThrow(/SHA-256/);
  });
});

describe('setMirrors', () => {
  const headOk = (size: number) =>
    (async () =>
      new Response(null, { headers: { 'content-length': String(size) } })) as typeof fetch;

  it('saves checked https mirrors to seed.json, drops the primary and duplicates, and re-signs', async () => {
    const { ctx, signedCount } = setup();
    const bytes = m4a('mirror me '.repeat(300));
    const { sha256 } = await addSong(ctx, meta, bytes);
    const primary = JSON.parse(readFileSync(ctx.seedJson, 'utf8')).tracks[0].webSeedUrl;
    const out = await setMirrors(
      ctx,
      sha256,
      ['https://m1.example/a.m4a', primary, ' https://m1.example/a.m4a ', ''],
      headOk(bytes.length),
    );
    expect(out.mirrors).toEqual(['https://m1.example/a.m4a']);
    expect(JSON.parse(readFileSync(ctx.seedJson, 'utf8')).tracks[0].mirrors).toEqual([
      'https://m1.example/a.m4a',
    ]);
    expect(signedCount()).toBe(2);
    await setMirrors(ctx, sha256, [], headOk(0));
    expect(JSON.parse(readFileSync(ctx.seedJson, 'utf8')).tracks[0]).not.toHaveProperty('mirrors');
  });

  it('refuses http links, a different-size file, an unreachable host and too many mirrors', async () => {
    const { ctx } = setup();
    const bytes = m4a('strict '.repeat(300));
    const { sha256 } = await addSong(ctx, meta, bytes);
    const ok = headOk(bytes.length);
    await expect(setMirrors(ctx, sha256, ['http://m.example/a'], ok)).rejects.toThrow(/https/);
    await expect(
      setMirrors(ctx, sha256, ['https://m.example/a'], headOk(bytes.length + 1)),
    ).rejects.toThrow(/identical/);
    const down = (async () => {
      throw new TypeError('ENOTFOUND');
    }) as typeof fetch;
    await expect(setMirrors(ctx, sha256, ['https://m.example/a'], down)).rejects.toThrow(/reach/);
    const many = Array.from({ length: 9 }, (_, i) => `https://m${i}.example/a`);
    await expect(setMirrors(ctx, sha256, many, ok)).rejects.toThrow(/At most 8/);
    await expect(setMirrors(ctx, 'nope', [], ok)).rejects.toThrow(/SHA-256/);
  });
});

describe('checkHealth', () => {
  it('reports up/down, reachable address and CORS', async () => {
    const { ctx } = setup();
    const fetchFn = (async (_u: string, init: RequestInit) =>
      init.method === 'OPTIONS'
        ? new Response(null, {
            status: 200,
            headers: { 'access-control-allow-origin': 'http://localhost:3100' },
          })
        : new Response(null, { status: 403 })) as unknown as typeof fetch;
    const h = await checkHealth(ctx, join(ctx.repoRoot, 'none.json'), fetchFn);
    expect(h).toMatchObject({
      local: { ok: true },
      public: { ok: true, status: 403 },
      cors: { ok: true },
      catalog: null,
    });
    expect(reached(502)).toBe(false);
    expect(reached(403)).toBe(true);
  });
});

describe('page script', () => {
  it('is valid JavaScript (escaping inside the template literal is easy to get wrong)', async () => {
    const { PAGE } = await import('../src/dashboard/ui');
    const script = /<script>([\s\S]*)<\/script>/.exec(PAGE)?.[1] ?? '';
    expect(script.length).toBeGreaterThan(500);
    const { Script } = await import('node:vm');
    expect(() => new Script(script)).not.toThrow();
  });
});
