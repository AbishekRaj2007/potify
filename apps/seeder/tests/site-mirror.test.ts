import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { S3Client, sha256Hex } from '@swarmplay/core';
import type { DashCtx } from '../src/dashboard/actions';
import { cleanSiteUrl, mirrorOnSite, siteMirrorOptionsFromEnv } from '../src/dashboard/site-mirror';

const SITE = 'https://swarm.example';
const m4a = (filler: string) =>
  new Uint8Array(
    Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypM4A '), Buffer.from(filler)]),
  );

/** A repo-shaped temp dir with one song in seed.json and its local file. */
async function setup(bytes = m4a('song '.repeat(200))) {
  const root = mkdtempSync(join(tmpdir(), 'site-mirror-'));
  mkdirSync(join(root, 'catalog', 'audio'), { recursive: true });
  writeFileSync(join(root, 'catalog', 'audio', 'a-song.m4a'), bytes);
  const sha = await sha256Hex(bytes);
  const seedJson = join(root, 'catalog', 'seed.json');
  const track = {
    id: '1',
    slug: 'a-song',
    title: 'Song',
    artist: 'A',
    durationS: 10,
    format: 'aac',
    bitrateKbps: 128,
    license: 'CC0-1.0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    sourceUrl: 'https://example.org/song',
    file: 'catalog/audio/a-song.m4a',
    infohash: 'a'.repeat(40),
    sha256: sha,
    sizeBytes: bytes.length,
    torrentUrl: null,
    webSeedUrl: 'https://mac.example/songs/x.m4a',
  };
  writeFileSync(seedJson, JSON.stringify({ version: 1, tracks: [track] }));
  let signed = 0;
  const ctx: DashCtx = {
    s3: new S3Client(
      { endpoint: 'https://s3.example', region: 'r', accessKeyId: 'k', secretAccessKey: 's' },
      { fetch: (async () => new Response(null)) as typeof fetch },
    ),
    b: {
      endpoint: '',
      region: '',
      publicUrl: '',
      bucket: '',
      accessKeyId: '',
      secretAccessKey: '',
    },
    seedJson,
    audioDir: join(root, 'catalog', 'audio'),
    repoRoot: root,
    blockedFile: join(root, 'catalog', 'blocked.json'),
    trackers: [],
    sign: async () => {
      signed++;
      return { tracks: 1, blocked: 0 };
    },
  };
  return { ctx, root, sha, seedJson, signedCount: () => signed };
}

describe('mirror on the site', () => {
  it('copies the identical file into public/mirror, adds the https mirror and re-signs', async () => {
    const { ctx, root, sha, seedJson, signedCount } = await setup();
    const out = await mirrorOnSite(ctx, sha, { siteUrl: `${SITE}/`, maxBytes: 1e6 });
    expect(out.url).toBe(`${SITE}/mirror/${sha}.m4a`);
    expect(out.file).toBe(`apps/web/public/mirror/${sha}.m4a`);
    const copied = new Uint8Array(readFileSync(join(root, out.file)));
    expect(await sha256Hex(copied)).toBe(sha);
    expect(JSON.parse(readFileSync(seedJson, 'utf8')).tracks[0].mirrors).toEqual([out.url]);
    expect(signedCount()).toBe(1);
    // running it again does not add a duplicate
    await mirrorOnSite(ctx, sha, { siteUrl: SITE, maxBytes: 1e6 });
    expect(JSON.parse(readFileSync(seedJson, 'utf8')).tracks[0].mirrors).toEqual([out.url]);
  });

  it('refuses files above the size limit, and copies nothing', async () => {
    const { ctx, root, sha } = await setup();
    await expect(mirrorOnSite(ctx, sha, { siteUrl: SITE, maxBytes: 100 })).rejects.toThrow(
      /mirror limit/,
    );
    expect(existsSync(join(root, 'apps', 'web', 'public', 'mirror'))).toBe(false);
  });

  it('refuses a local file that changed since it was hashed', async () => {
    const { ctx, root, sha } = await setup();
    writeFileSync(join(root, 'catalog', 'audio', 'a-song.m4a'), m4a('edited'));
    await expect(mirrorOnSite(ctx, sha, { siteUrl: SITE, maxBytes: 1e6 })).rejects.toThrow(
      /no longer matches/,
    );
  });

  it('accepts only an https site address (or a local dev server)', () => {
    expect(cleanSiteUrl('https://swarm.example/')).toBe('https://swarm.example');
    expect(cleanSiteUrl('http://localhost:3100')).toBe('http://localhost:3100');
    expect(() => cleanSiteUrl(undefined)).toThrow(/Set SITE_URL/);
    expect(() => cleanSiteUrl('http://swarm.example')).toThrow(/https/);
    expect(() => cleanSiteUrl('https://swarm.example/app')).toThrow(/no path/);
  });

  it('reads its settings from the environment', () => {
    expect(siteMirrorOptionsFromEnv({ SITE_URL: SITE, SITE_MIRROR_MAX_MB: '25' })).toEqual({
      siteUrl: SITE,
      maxBytes: 25 * 1024 * 1024,
    });
    expect(siteMirrorOptionsFromEnv({}).maxBytes).toBe(10 * 1024 * 1024);
  });
});
