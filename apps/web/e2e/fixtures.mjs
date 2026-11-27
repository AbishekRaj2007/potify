#!/usr/bin/env node
// E2E fixtures. The repo ships no music, so the test run synthesizes three short test tones, builds torrents,
// and publishes a SIGNED test channel (with a throwaway key) into apps/web/public. `teardown` removes
// everything again and re-signs your real catalog (if you have a channel key).
//   node e2e/fixtures.mjs setup | teardown
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const work = join(root, '.e2e');
const pub = join(root, 'apps', 'web', 'public');
const TITLES = ['E2E Tone One', 'E2E Tone Two', 'E2E Tone Three'];
const run = (cmd, args, env = {}) => {
  // On Windows `pnpm` is a .cmd file, which Node only runs through a shell. Only pnpm gets one: the ffmpeg
  // calls pass file names with spaces, which a shell would split. (pnpm's arguments here have no spaces, so
  // they are passed as one command line, the form Node expects with a shell.)
  const shell = process.platform === 'win32' && cmd === 'pnpm';
  const r = spawnSync(shell ? [cmd, ...args].join(' ') : cmd, shell ? [] : args, {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, ...env },
    shell,
  });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed`);
};
const fixtureEnv = {
  SEED_JSON: join(work, 'seed.json'),
  LIBRARY_DIR: join(work, 'audio'),
  TORRENTS_DIR: join(work, 'torrents'),
  CHANNEL_KEY_FILE: join(work, 'key.json'),
};

function setup() {
  // Never clobber real content.
  const real = existsSync(join(pub, 'audio'))
    ? readdirSync(join(pub, 'audio')).filter((f) => !f.startsWith('e2e-'))
    : [];
  if (real.length)
    throw new Error(
      'apps/web/public/audio has real tracks; refusing to run E2E fixtures over them.',
    );
  rmSync(work, { recursive: true, force: true });
  mkdirSync(fixtureEnv.LIBRARY_DIR, { recursive: true });
  const tracks = TITLES.map((title, i) => {
    const slug = `e2e-tone-${i + 1}`;
    run('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=${330 + i * 110}:duration=20`,
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-movflags',
      '+faststart',
      '-map_metadata',
      '-1',
      join(fixtureEnv.LIBRARY_DIR, `${slug}.m4a`),
    ]);
    return {
      id: slug,
      slug,
      title,
      artist: 'E2E Tester',
      album: 'Fixtures',
      durationS: 20,
      format: 'aac',
      bitrateKbps: 128,
      license: 'CC0',
      licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      sourceUrl: 'https://example.org/e2e',
      file: `.e2e/audio/${slug}.m4a`,
      infohash: null,
      sha256: null,
      sizeBytes: null,
      torrentUrl: null,
      webSeedUrl: null,
    };
  });
  // An MP3 for the Publish page's in-browser conversion test (not part of the library).
  mkdirSync(join(work, 'convert'), { recursive: true });
  run('ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=550:duration=5',
    '-c:a',
    'libmp3lame',
    '-b:a',
    '128k',
    join(work, 'convert', 'tone.mp3'),
  ]);
  // Lossless sources: a 24-bit FLAC (must be shared untouched), plus ALAC in an .m4a and a WAV (must become FLAC).
  const lossless = (name, codec, ...extra) =>
    run('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=770:duration=4',
      '-c:a',
      codec,
      '-ar',
      '48000',
      ...extra,
      join(work, 'convert', name),
    ]);
  lossless('lossless.flac', 'flac', '-sample_fmt', 's32', '-strict', '-2');
  lossless('lossless-alac.m4a', 'alac');
  lossless('lossless.wav', 'pcm_s24le');
  // A distinct song for the nearby-lobby test (same encoder settings as the real library).
  run('ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=660:duration=12',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-movflags',
    '+faststart',
    '-map_metadata',
    '-1',
    '-metadata',
    'title=Nearby Tone',
    '-metadata',
    'artist=Alice Band',
    join(work, 'convert', 'nearby.m4a'),
  ]);
  // A cover picture, an MP3 that carries it (for the cover-art tests), and one more
  // copy inside the local folder below.
  const coverPng = join(work, 'convert', 'cover.png');
  run('ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=0xfa243c:s=400x300:d=1',
    '-frames:v',
    '1',
    coverPng,
  ]);
  run('ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=6',
    '-i',
    coverPng,
    '-map',
    '0:a',
    '-map',
    '1:v',
    '-c:a',
    'libmp3lame',
    '-c:v',
    'copy',
    '-id3v2_version',
    '3',
    '-metadata',
    'title=Art Tone',
    '-metadata',
    'artist=Cover Band',
    '-metadata:s:v',
    'title=Album cover',
    '-metadata:s:v',
    'comment=Cover (front)',
    join(work, 'convert', 'art.mp3'),
  ]);
  // A small TAGGED music folder (with a sub-folder and a non-audio file) for the welcome / My music tests.
  const album = join(work, 'music', 'Album One');
  mkdirSync(album, { recursive: true });
  const tagged = (file, title, hz, codec) =>
    run('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=${hz}:duration=6`,
      '-c:a',
      codec,
      '-metadata',
      `title=${title}`,
      '-metadata',
      'artist=Band One',
      '-metadata',
      'album=Album One',
      ...(file.endsWith('.m4a') ? ['-movflags', '+faststart'] : []),
      file,
    ]);
  tagged(join(album, '01 alpha.mp3'), 'Alpha Song', 700, 'libmp3lame');
  // Gamma has a picture inside; the others do not (they keep their gradient).
  run('ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=900:duration=6',
    '-i',
    coverPng,
    '-map',
    '0:a',
    '-map',
    '1:v',
    '-c:a',
    'libmp3lame',
    '-c:v',
    'copy',
    '-id3v2_version',
    '3',
    '-metadata',
    'title=Gamma Song',
    '-metadata',
    'artist=Band One',
    '-metadata',
    'album=Album One',
    '-metadata:s:v',
    'title=Album cover',
    '-metadata:s:v',
    'comment=Cover (front)',
    join(album, '03 gamma.mp3'),
  ]);
  tagged(join(album, '02 beta.m4a'), 'Beta Song', 800, 'aac');
  writeFileSync(join(work, 'music', 'notes.txt'), 'not audio');
  writeFileSync(fixtureEnv.SEED_JSON, JSON.stringify({ version: 1, tracks }));
  run('pnpm', ['--filter', '@swarmplay/seeder', 'build-catalog'], fixtureEnv);
  run('pnpm', ['--filter', '@swarmplay/seeder', 'channel', 'keygen'], fixtureEnv);
  run('pnpm', ['--filter', '@swarmplay/seeder', 'channel', 'sign'], fixtureEnv);
}

function teardown() {
  for (const dir of ['audio', 'torrents']) {
    const d = join(pub, dir);
    if (existsSync(d)) for (const f of readdirSync(d)) if (f.startsWith('e2e-')) rmSync(join(d, f));
  }
  rmSync(work, { recursive: true, force: true });
  // Put the real signed catalog back (empty or not), if the publisher has a key.
  if (existsSync(join(root, 'catalog', 'channel.key.json')))
    run('pnpm', ['--filter', '@swarmplay/seeder', 'channel', 'sign']);
  else restoreCommittedCatalog();
}

/**
 * Without the key (CI, contributors), restore the catalog that is committed to git. Deleting the folder, as this
 * used to, removed the real songs' catalog from a contributor's checkout, one commit away from taking it off the
 * live site. If git cannot restore it (no catalog committed, or not a git checkout), remove the test catalog.
 */
function restoreCommittedCatalog() {
  const r = spawnSync('git', ['checkout', '--', 'apps/web/public/catalog'], {
    cwd: root,
    stdio: 'ignore',
  });
  if (r.status !== 0) rmSync(join(pub, 'catalog'), { recursive: true, force: true });
}

const cmd = process.argv[2];
if (cmd === 'setup') setup();
else if (cmd === 'teardown') teardown();
else throw new Error('usage: fixtures.mjs setup|teardown');
