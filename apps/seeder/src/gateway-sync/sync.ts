/**
 * `pnpm catalog:sync-gateway`: serve the songs in your ButterDB project's bucket (the "personal" project shown in the
 * ButterDB admin app) to every listener, through ButterGateway's public address.
 *
 * For each audio file in the bucket:
 *   - its SHA-256 is computed (downloaded once, then remembered in ~/.swarmplay/gateway-hashes.json);
 *   - if it matches a song in catalog/seed.json, that song's web seed becomes the file's public gateway link, its
 *     .torrent is rebuilt with that link (same infohash) and saved in apps/web/public/catalog/torrents/;
 *   - a wrong stored content type (e.g. audio/x-flac, which Safari refuses) is corrected in place;
 *   - a file with no catalog entry is skipped until you add it with its license and source (rule 1):
 *       pnpm catalog:sync-gateway -- --add "<file name>" --license CC-BY-4.0 --source https://...   (or --own-work)
 * Then the catalog is re-signed. Commit and push apps/web/public/catalog/ to publish it.
 * Flags: --dry-run (report only, change nothing).
 */
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  closeSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import parseTorrent from 'parse-torrent';
import {
  GatewayClient,
  GatewayError,
  objectPath,
  publicObjectUrl,
  readAudioTags,
  sniffAudioMime,
  type GatewayObject,
} from '@swarmplay/core';
import { makeTorrent } from '../build-catalog';
import { blockedFile, signCatalog } from '../catalog-sign';
import { loadConfig } from '../config';
import { FORMAT_BY_EXT, validateNewSong } from '../dashboard/actions';
import { readSeed, type SeedTrack } from '../seed-file';
import {
  flacDurationSeconds,
  hashCacheKey,
  isAudioKey,
  parseGatewayConfig,
  slugify,
  type GatewaySyncConfig,
} from './lib';

const CONFIG = process.env.GATEWAY_CONFIG ?? join(homedir(), '.swarmplay', 'gateway.json');
const HASHES = join(homedir(), '.swarmplay', 'gateway-hashes.json');
const SITE_URL = (process.env.SITE_URL ?? 'https://swarmplay.vercel.app').replace(/\/+$/, '');
const run = promisify(execFile);

export function loadGatewayConfig(): GatewaySyncConfig {
  if (!existsSync(CONFIG)) throw new Error(`No ${CONFIG}. See docs/guide/gateway.md.`);
  if (statSync(CONFIG).mode & 0o077)
    throw new Error(`${CONFIG} holds a secret key: run  chmod 600 ${CONFIG}`);
  return parseGatewayConfig(JSON.parse(readFileSync(CONFIG, 'utf8')), CONFIG);
}

const readHashes = (): Record<string, string> =>
  existsSync(HASHES) ? (JSON.parse(readFileSync(HASHES, 'utf8')) as Record<string, string>) : {};

function head(path: string, n = 64): Uint8Array {
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(n);
    const read = readSync(fd, buf, 0, n, 0);
    return new Uint8Array(buf.subarray(0, read));
  } finally {
    closeSync(fd);
  }
}

/**
 * Download an object to `dest` in byte ranges while hashing it. The gateway caps each request at about 120 s and a
 * whole 55 MB file through Telegram takes about that long, so ranges of 8 MiB (each retried on failure) are reliable.
 * Nothing is held in memory beyond one range.
 */
const SLICE = 8 * 1024 * 1024;
async function download(url: string, dest: string, size: number): Promise<string> {
  const hash = createHash('sha256');
  const out = openSync(dest, 'w');
  try {
    for (let start = 0; start < size; start += SLICE) {
      const end = Math.min(start + SLICE, size) - 1;
      let bytes: Uint8Array | null = null;
      for (let attempt = 1; attempt <= 4 && !bytes; attempt++) {
        try {
          const res = await fetch(url, {
            headers: { range: `bytes=${start}-${end}` },
            signal: AbortSignal.timeout(110_000),
          });
          if (res.status !== 206 && !(res.status === 200 && start === 0 && end === size - 1))
            throw new Error(`HTTP ${res.status}`);
          const b = new Uint8Array(await res.arrayBuffer());
          if (b.length !== end - start + 1) throw new Error(`short range (${b.length} bytes)`);
          bytes = b;
        } catch (e) {
          if (attempt === 4)
            throw new Error(`download failed at byte ${start}: ${(e as Error).message}`);
        }
      }
      if (!bytes) throw new Error(`download failed at byte ${start}`);
      hash.update(bytes);
      writeSync(out, bytes);
      process.stdout.write('.');
    }
  } finally {
    closeSync(out);
  }
  return hash.digest('hex');
}

async function durationSeconds(path: string): Promise<number | null> {
  const flac = flacDurationSeconds(head(path));
  if (flac) return flac;
  try {
    const { stdout } = await run('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'default=nw=1:nk=1',
      path,
    ]);
    const d = Number(stdout.trim());
    return d > 0 ? d : null;
  } catch {
    return null;
  }
}

async function withRetry<T>(what: string, fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      // Right after `serve` starts, the gateway answers "TelegramUnavailable, retry in N s" while it connects.
      if (e instanceof GatewayError && e.retryAfter > 0 && attempt < 8) {
        console.log(`… ${what}: gateway not ready, retrying in ${e.retryAfter}s`);
        await new Promise((r) => setTimeout(r, e.retryAfter * 1000));
        continue;
      }
      throw e;
    }
  }
}

export interface AddRequest {
  key: string;
  license: string;
  licenseUrl?: string;
  source?: string;
  ownWork: boolean;
  title?: string;
  artist?: string;
}

function parseArgs(argv: string[]): { dryRun: boolean; add: AddRequest | null } {
  const get = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const key = get('--add');
  return {
    dryRun: argv.includes('--dry-run'),
    add: key
      ? {
          key,
          license: get('--license') ?? '',
          licenseUrl: get('--license-url'),
          source: get('--source'),
          ownWork: argv.includes('--own-work'),
          title: get('--title'),
          artist: get('--artist'),
        }
      : null,
  };
}

/**
 * The license applied automatically to new songs found in the bucket (by the watcher). The publisher chooses it once
 * in ~/.swarmplay/gateway.json ("autoAdd"); without it, new songs are only listed, never added (rule 1).
 */
export type AutoAdd = Omit<AddRequest, 'key' | 'title' | 'artist'>;

export interface SyncResult {
  changed: boolean;
  added: string[];
  skipped: string[];
}

export async function runSync(opts: {
  dryRun?: boolean;
  add?: AddRequest | null;
  autoAdd?: AutoAdd | null;
  quiet?: boolean;
}): Promise<SyncResult> {
  const { dryRun = false, add = null, autoAdd = null } = opts;
  const added: string[] = [];
  const skipped: string[] = [];
  const log = opts.quiet ? () => undefined : console.log;
  const cfg = loadConfig();
  const blocked = new Set<string>(
    existsSync(blockedFile) ? (JSON.parse(readFileSync(blockedFile, 'utf8')) as string[]) : [],
  );
  const g = loadGatewayConfig();
  const client = new GatewayClient({
    baseUrl: g.baseUrl,
    keyId: g.accessKeyId,
    secret: g.secretAccessKey,
  });
  const seed = existsSync(cfg.seedJson) ? readSeed(cfg.seedJson) : { version: 1, tracks: [] };
  const bySha = new Map(seed.tracks.filter((t) => t.sha256).map((t) => [t.sha256 as string, t]));
  const hashes = readHashes();
  const torrentDir = join(cfg.repoRoot, 'apps', 'web', 'public', 'catalog', 'torrents');
  const work = mkdtempSync(join(tmpdir(), 'swarmplay-sync-'));
  let changed = false;

  try {
    const objects = (
      await withRetry('listing the bucket', () => client.listObjects(g.bucket))
    ).filter((o) => isAudioKey(o.key));
    if (add && !objects.some((o) => o.key === add.key))
      throw new Error(`"${add.key}" is not in bucket "${g.bucket}".`);
    console.log(`${objects.length} audio file(s) in "${g.bucket}"\n`);

    for (const o of objects) {
      const localUrl = `${g.baseUrl}${objectPath(g.bucket, o.key)}`;
      let file: string | null = null;
      let sha = hashes[hashCacheKey(o)];
      if (!sha) {
        process.stdout.write(
          `… hashing ${o.key} (downloading ${(o.size / 1048576).toFixed(1)} MiB)`,
        );
        file = join(work, `${randomUUID()}${extname(o.key).toLowerCase()}`);
        sha = await download(localUrl, file, o.size);
        hashes[hashCacheKey(o)] = sha;
        // Saved now, not at the end: if this song is refused later, it is not downloaded again every minute.
        writeFileSync(HASHES, JSON.stringify(hashes, null, 2) + '\n', { mode: 0o600 });
        process.stdout.write(' done\n');
      }
      let track = bySha.get(sha);

      if (blocked.has(sha)) {
        log(`- skipped (on the blocklist): ${o.key}`);
        continue; // rule 5: a blocked file is never served, whatever is in the bucket
      }
      const request: AddRequest | null =
        add?.key === o.key ? add : autoAdd ? { key: o.key, ...autoAdd } : null;
      if (!track && request && !dryRun) {
        file ??= join(work, `${randomUUID()}${extname(o.key).toLowerCase()}`);
        if (!existsSync(file)) await download(localUrl, file, o.size);
        try {
          track = await newTrack(o, request, file, sha, cfg.repoRoot);
        } catch (e) {
          // One refused song (e.g. no artist tag) must not stop the others. It is reported, and the rest go on.
          skipped.push(o.key);
          console.log(`! not added: ${o.key}: ${e instanceof Error ? e.message : String(e)}`);
          continue;
        }
        seed.tracks.push(track);
        bySha.set(sha, track);
        changed = true;
        added.push(track.title);
        log(`+ added to the catalog: ${track.title} (${track.license})`);
      }
      if (!track) {
        skipped.push(o.key);
        console.log(`- skipped (not in the catalog yet): ${o.key}`);
        console.log(
          `    add it: pnpm catalog:sync-gateway -- --add "${o.key}" --license <CC0|CC-BY-4.0|...> --source <https://...>   (or --own-work)`,
        );
        continue;
      }

      // 1. Content type: the bytes decide (Safari refuses FLAC labelled audio/x-flac).
      const typeOf = (p: string | null) => (p ? sniffAudioMime(head(p, 16)) : null);
      let mime = typeOf(file) ?? typeOf(localCopy(track, cfg.repoRoot, o.size));
      if (!mime) {
        const r = await fetch(localUrl, { headers: { range: 'bytes=0-15' } });
        mime = sniffAudioMime(new Uint8Array(await r.arrayBuffer()));
      }
      if (mime && o.contentType !== mime) {
        if (dryRun) console.log(`  would relabel ${o.key}: ${o.contentType} -> ${mime}`);
        else {
          const { etag } = await client.setContentType(g.bucket, o.key, mime);
          if (etag) hashes[hashCacheKey({ ...o, etag })] = sha;
          console.log(`  relabelled ${o.key}: ${o.contentType} -> ${mime}`);
        }
      }

      // 2. Point the song at the gateway and rebuild its .torrent with that web seed.
      const webSeedUrl = publicObjectUrl(g.publicUrl, g.bucket, o.key);
      const ext = extname(o.key).toLowerCase();
      const torrentName = `${sha}${ext}.torrent`;
      const torrentUrl = `${SITE_URL}/catalog/torrents/${torrentName}`;
      if (
        track.webSeedUrl === webSeedUrl &&
        track.torrentUrl === torrentUrl &&
        existsSync(join(torrentDir, torrentName))
      ) {
        console.log(`✓ ${track.title}: already served from the gateway`);
        continue;
      }
      // The infohash covers the file NAME inside the torrent, so build it from a file named exactly like before.
      const source =
        localCopy(track, cfg.repoRoot, o.size) ??
        (await namedCopy(track, file, localUrl, o.size, work));
      const torrent = await makeTorrent(source, { trackers: cfg.trackers, webSeedUrl });
      const parsed = await parseTorrent(torrent);
      if (track.infohash && parsed.infoHash !== track.infohash)
        throw new Error(
          `${track.title}: infohash would change (${track.infohash} -> ${parsed.infoHash}); stopping.`,
        );
      if (dryRun) {
        console.log(`  would serve ${track.title} from ${webSeedUrl}`);
        continue;
      }
      mkdirSync(torrentDir, { recursive: true });
      writeFileSync(join(torrentDir, torrentName), torrent);
      track.infohash = parsed.infoHash;
      track.webSeedUrl = webSeedUrl;
      track.torrentUrl = torrentUrl;
      changed = true;
      console.log(`✓ ${track.title}: now served from the gateway`);
    }

    // The hash cache is only a local memo (not a catalog change), so it is kept on a dry run too.
    writeFileSync(HASHES, JSON.stringify(hashes, null, 2) + '\n', { mode: 0o600 });
    if (changed && !dryRun) {
      writeFileSync(cfg.seedJson, JSON.stringify(seed, null, 2) + '\n');
      await signCatalog();
      console.log(
        '\nPublish it: commit and push apps/web/public/catalog/ (default.json and torrents/).',
      );
    } else log(dryRun ? '\nDry run: nothing changed.' : '\nNothing to change.');
    return { changed: changed && !dryRun, added, skipped };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** The song's own local file, if present and the right size (it carries the torrent's original file name). */
function localCopy(track: SeedTrack, repoRoot: string, size: number): string | null {
  const p = join(repoRoot, track.file);
  return existsSync(p) && statSync(p).size === size ? p : null;
}

async function namedCopy(
  track: SeedTrack,
  file: string | null,
  url: string,
  size: number,
  work: string,
): Promise<string> {
  const dir = mkdtempSync(join(work, 'named-'));
  const dest = join(dir, basename(track.file));
  if (file && existsSync(file)) copyFileSync(file, dest);
  else await download(url, dest, size);
  return dest;
}

async function newTrack(
  o: GatewayObject,
  a: AddRequest,
  file: string,
  sha: string,
  repoRoot: string,
): Promise<SeedTrack> {
  const tags = readAudioTags(head(file, 2 * 1024 * 1024));
  const duration = await durationSeconds(file);
  if (!duration) throw new Error(`Could not read the duration of ${o.key}.`);
  const meta = {
    fileName: o.key,
    title: a.title ?? tags.title ?? basename(o.key, extname(o.key)),
    artist: a.artist ?? tags.artist ?? '',
    album: tags.album,
    durationS: duration,
    bitrateKbps: Math.max(1, Math.round((o.size * 8) / duration / 1000)),
    license: a.license,
    licenseUrl: a.licenseUrl,
    sourceUrl: a.source,
    ownWork: a.ownWork,
  };
  const { format, licenseUrl, sourceUrl } = validateNewSong(meta); // rule 1: license + source, or own work
  const ext = extname(o.key).toLowerCase();
  if (!FORMAT_BY_EXT[ext]) throw new Error(`Unsupported file type: ${ext}`);
  // Keep a local copy under a stable name: future .torrent rebuilds must use the same file name.
  const slug = slugify(`${meta.artist}-${meta.title}`);
  const rel = join('catalog', 'audio', `${slug}${ext}`);
  mkdirSync(join(repoRoot, 'catalog', 'audio'), { recursive: true });
  copyFileSync(file, join(repoRoot, rel));
  return {
    id: randomUUID(),
    slug,
    title: meta.title.trim(),
    artist: meta.artist.trim(),
    ...(meta.album ? { album: meta.album } : {}),
    durationS: Math.round(duration),
    format,
    bitrateKbps: meta.bitrateKbps,
    license: a.license,
    licenseUrl,
    sourceUrl,
    file: rel,
    infohash: null,
    sha256: sha,
    sizeBytes: o.size,
    torrentUrl: null,
    webSeedUrl: null,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runSync(parseArgs(process.argv.slice(2))).catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
