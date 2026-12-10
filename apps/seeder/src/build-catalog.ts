/**
 * `pnpm catalog:build`: turns catalog/audio/*.m4a + seed.json metadata into a servable catalog.
 *   1. sha256 + size of every file
 *   2. a .torrent per file (single-file torrent, 64 KiB pieces, trackers + BEP-19 web seed url-list)
 *   3. seed.json updated with infohash / sha256 / sizeBytes / torrentUrl / webSeedUrl (`mirrors` are kept and
 *      written into the torrent's url-list after the primary)
 *   4. files copied to apps/web/public/{audio,torrents} so Next serves them in dev
 *   5. loudness measured with ffmpeg when it is installed (players turn loud songs down); kept as is otherwise
 *      (in production the same files live in R2; see docs/decisions.md)
 *
 * Piece length: small pieces (64 KiB) = a first playable range arrives sooner and a corrupted piece
 * costs little to re-fetch. Trade-off: more pieces = a bigger .torrent (a few KB for ~1.5 MB files).
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import createTorrent from 'create-torrent';
import parseTorrent from 'parse-torrent';
import { sha256Hex, webSeedUrls } from '@swarmplay/core';
import { loadConfig } from './config';
import { measureFileLoudness } from './loudness-file';
import { readSeed } from './seed-file';
import { isMain } from './is-main';

const PIECE_LENGTH = 64 * 1024;

export function makeTorrent(
  filePath: string,
  /** `webSeedUrls`: primary first, then mirrors (BEP-19 url-list; outside the info dict, so the infohash is unchanged). */
  opts: { trackers: string[]; webSeedUrl?: string; webSeedUrls?: string[] },
): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    createTorrent(
      filePath,
      {
        name: basename(filePath),
        pieceLength: PIECE_LENGTH,
        announceList: opts.trackers.map((t) => [t]),
        urlList: [
          ...new Set([...(opts.webSeedUrl ? [opts.webSeedUrl] : []), ...(opts.webSeedUrls ?? [])]),
        ],
        createdBy: 'swarmplay',
        // Fixed date => byte-identical .torrent files for the same input.
        creationDate: new Date(0),
      },
      (err, buf) => (err ? reject(err) : resolve(buf)),
    );
  });
}

async function main(): Promise<void> {
  const cfg = loadConfig();
  const seed = readSeed(cfg.seedJson);
  const webAudio = join(cfg.repoRoot, 'apps', 'web', 'public', 'audio');
  const webTorrents = join(cfg.repoRoot, 'apps', 'web', 'public', 'torrents');
  mkdirSync(cfg.torrentsDir, { recursive: true });
  mkdirSync(webAudio, { recursive: true });
  mkdirSync(webTorrents, { recursive: true });
  const torrentBase = cfg.webSeedBase.replace(/\/audio$/, '') + '/torrents';

  for (const t of seed.tracks) {
    const filePath = join(cfg.repoRoot, t.file);
    const bytes = new Uint8Array(readFileSync(filePath));
    const file = basename(t.file);
    const webSeedUrl = `${cfg.webSeedBase}/${file}`;
    const torrent = await makeTorrent(filePath, {
      trackers: cfg.trackers,
      webSeedUrls: webSeedUrls({ webSeedUrl, mirrors: t.mirrors }),
    });
    const parsed = await parseTorrent(torrent);
    t.sha256 = await sha256Hex(bytes);
    t.sizeBytes = bytes.length;
    t.infohash = parsed.infoHash;
    t.webSeedUrl = webSeedUrl;
    t.torrentUrl = `${torrentBase}/${file}.torrent`;
    const lufs = await measureFileLoudness(filePath);
    if (lufs !== null) t.loudnessLufs = lufs;
    writeFileSync(join(cfg.torrentsDir, `${file}.torrent`), torrent);
    writeFileSync(join(webTorrents, `${file}.torrent`), torrent);
    copyFileSync(filePath, join(webAudio, file));
    const loud = t.loudnessLufs !== undefined ? `  ${t.loudnessLufs} LUFS` : '';
    console.log(
      `${t.slug.padEnd(22)} ${parsed.infoHash}  ${(bytes.length / 1024).toFixed(0)} KiB${loud}`,
    );
  }
  writeFileSync(cfg.seedJson, JSON.stringify(seed, null, 2) + '\n');
  console.log(`\nupdated ${cfg.seedJson}`);
}

if (isMain(import.meta.url)) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
