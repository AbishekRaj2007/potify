import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebTorrent from 'webtorrent';
import parseTorrent from 'parse-torrent';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  TrackFetcher,
  createHttpTransport,
  sha256Hex,
  scrapeTracker,
  type CatalogTrack,
  type TrackCache,
} from '@swarmplay/core';
import { makeTorrent } from '../src/build-catalog';
import { createNodeSwarmTransport } from '../src/node-transport';
import { startTracker } from '../src/tracker';

/**
 * Phase 2 acceptance criteria against a REAL swarm (no WebTorrent mocks):
 *  - with the seeder only, a client gets the track
 *  - with 2 clients, the second gets > 0 bytes from the first (seeder gone)
 *  - the web seed serves a track with zero peers
 *  - a corrupted web seed is detected (pieces fail their hash) and never completes
 */
const clientOpts = { dht: false, lsd: false, natUpnp: false, natPmp: false, utp: false } as const;

let tracker: Awaited<ReturnType<typeof startTracker>>;
let announce: string;
let dir: string;
let file: string;
let data: Uint8Array;
let torrentBytes: Uint8Array;
let infohash: string;
let webseed: Server;
let webseedUrl: string;
let corruptSeed: Server;
let corruptUrl: string;
let track: CatalogTrack;
const clients: WebTorrent[] = [];
const mkClient = () => {
  const c = new WebTorrent(clientOpts);
  clients.push(c);
  return c;
};

function rangeServer(body: Uint8Array): Promise<Server> {
  return new Promise((resolve) => {
    const s = createServer((req, res) => {
      const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
      if (!m)
        return void res
          .writeHead(200, { 'content-length': body.length, 'accept-ranges': 'bytes' })
          .end(Buffer.from(body));
      const start = Number(m[1]);
      const end = m[2] ? Number(m[2]) : body.length - 1;
      res
        .writeHead(206, {
          'content-range': `bytes ${start}-${end}/${body.length}`,
          'content-length': end - start + 1,
          'accept-ranges': 'bytes',
        })
        .end(Buffer.from(body.subarray(start, end + 1)));
    }).listen(0, '127.0.0.1', () => resolve(s));
  });
}

beforeAll(async () => {
  tracker = await startTracker(0);
  announce = `http://127.0.0.1:${(tracker.http?.address() as AddressInfo).port}/announce`;
  dir = mkdtempSync(join(tmpdir(), 'swarmplay-'));
  data = new Uint8Array(randomBytes(400 * 1024)); // ~7 pieces of 64 KiB
  file = join(dir, 'song.bin');
  writeFileSync(file, data);

  webseed = await rangeServer(data);
  webseedUrl = `http://127.0.0.1:${(webseed.address() as AddressInfo).port}/song.bin`;
  const bad = new Uint8Array(data);
  for (let i = 0; i < bad.length; i += 4096) bad[i] = (bad[i] ?? 0) ^ 0xff; // flip a byte in every piece
  corruptSeed = await rangeServer(bad);
  corruptUrl = `http://127.0.0.1:${(corruptSeed.address() as AddressInfo).port}/song.bin`;

  torrentBytes = await makeTorrent(file, { trackers: [announce], webSeedUrl: webseedUrl });
  infohash = (await parseTorrent(torrentBytes)).infoHash;
  track = {
    id: 't',
    title: 'T',
    artist: 'A',
    durationS: 10,
    infohash,
    sha256: await sha256Hex(data),
    sizeBytes: data.length,
    format: 'aac',
    bitrateKbps: 128,
    license: 'CC0',
    status: 'active',
    webSeedUrl: webseedUrl,
  };
});

afterAll(async () => {
  await Promise.all(
    clients.filter((c) => !c.destroyed).map((c) => new Promise<void>((r) => c.destroy(() => r()))),
  );
  webseed.close();
  corruptSeed.close();
  await new Promise<void>((r) => tracker.close(() => r()));
});

const memoryCache = (onStore?: (t: CatalogTrack, d: Uint8Array) => void): TrackCache => ({
  open: async () => null,
  store: async (t, d) => (onStore?.(t, d), 'cached'),
});

describe('swarm integration (real WebTorrent)', () => {
  it('seeder + client A: A downloads from the seeder over the swarm, verified by sha256', async () => {
    // Torrent WITHOUT web seed here, so the only possible source is the peer (the seeder).
    const noWebSeed = await makeTorrent(file, {
      trackers: [announce],
      webSeedUrl: 'http://127.0.0.1:1/unused',
    });
    const seeder = mkClient();
    const seeded = seeder.add(noWebSeed, {
      path: dir,
      announce: [announce],
      webSeeds: false,
    } as never);
    await new Promise((r) => seeded.once('ready', r));

    const a = mkClient();
    const fetcher = new TrackFetcher({
      cache: memoryCache(),
      swarm: createNodeSwarmTransport({
        client: a,
        loadTorrent: async () => noWebSeed,
        trackers: [announce],
      }),
      isBlocked: () => false,
      sha256: sha256Hex,
      swarmReadyTimeoutMs: 15_000,
    });
    const h = await fetcher.fetch({ ...track, webSeedUrl: null });
    const report = await h.done;
    expect(report).toMatchObject({ verified: true, transport: 'swarm' });
    expect(report.sourceMix.peers).toBeGreaterThan(0);
    await new Promise<void>((r) => seeder.destroy(() => r()));
  });

  it('client B gets bytes from client A once the seeder is gone (peer-to-peer)', async () => {
    const noWebSeed = await makeTorrent(file, {
      trackers: [announce],
      webSeedUrl: 'http://127.0.0.1:1/unused',
    });
    const seeder = mkClient();
    const t0 = seeder.add(noWebSeed, { path: dir, announce: [announce] });
    await new Promise((r) => t0.once('ready', r));

    // A re-seeds from its "cache" after verification, exactly what the browser does.
    const aSeedClient = mkClient();
    const aTransportClient = mkClient();
    const fetchA = new TrackFetcher({
      cache: memoryCache((_t, bytes) => {
        aSeedClient.seed(bytes, { name: 'song.bin', pieceLength: 64 * 1024, announce: [announce] });
      }),
      swarm: createNodeSwarmTransport({
        client: aTransportClient,
        loadTorrent: async () => noWebSeed,
        trackers: [announce],
      }),
      isBlocked: () => false,
      sha256: sha256Hex,
      swarmReadyTimeoutMs: 15_000,
    });
    await (
      await fetchA.fetch({ ...track, webSeedUrl: null })
    ).done;
    await new Promise<void>((r) => seeder.destroy(() => r())); // the original seeder disappears

    const bClient = mkClient();
    const fetchB = new TrackFetcher({
      cache: memoryCache(),
      swarm: createNodeSwarmTransport({
        client: bClient,
        loadTorrent: async () => noWebSeed,
        trackers: [announce],
      }),
      isBlocked: () => false,
      sha256: sha256Hex,
      swarmReadyTimeoutMs: 20_000,
    });
    const reportB = await (await fetchB.fetch({ ...track, webSeedUrl: null })).done;
    expect(reportB.verified).toBe(true);
    expect(reportB.sourceMix.peers).toBeGreaterThan(0); // AC: second client gets > 0 bytes from the first
    expect(reportB.sourceMix.webseed).toBe(0);
  });

  it('with ZERO peers the web seed alone serves the track (works with 0 or 1 users)', async () => {
    const c = mkClient();
    const fetcher = new TrackFetcher({
      cache: memoryCache(),
      swarm: createNodeSwarmTransport({
        client: c,
        loadTorrent: async () => torrentBytes,
        trackers: [announce],
      }),
      isBlocked: () => false,
      sha256: sha256Hex,
      swarmReadyTimeoutMs: 15_000,
    });
    const report = await (await fetcher.fetch(track)).done;
    expect(report.verified).toBe(true);
    expect(report.sourceMix.webseed).toBeGreaterThan(0);
    expect(report.sourceMix.peers).toBe(0);
  });

  it('plain HTTP transport (Phase 1 / last resort) also verifies', async () => {
    const fetcher = new TrackFetcher({
      cache: memoryCache(),
      http: createHttpTransport(),
      isBlocked: () => false,
      sha256: sha256Hex,
    });
    const h = await fetcher.fetch(track);
    expect(h.transport).toBe('http');
    expect((await h.done).verified).toBe(true);
  });

  it('mirrors: the .torrent lists every source, keeps its infohash, and a dead first web seed is survived', async () => {
    const dead = 'http://127.0.0.1:1/song.bin';
    const multi = await makeTorrent(file, {
      trackers: [announce],
      webSeedUrls: [dead, webseedUrl],
    });
    const parsed = await parseTorrent(multi);
    expect(parsed.infoHash).toBe(infohash); // url-list is outside the info dict
    expect(parsed.urlList).toEqual([dead, webseedUrl]);
    const fetcher = new TrackFetcher({
      cache: memoryCache(),
      swarm: createNodeSwarmTransport({
        client: mkClient(),
        loadTorrent: async () => multi,
        trackers: [announce],
      }),
      isBlocked: () => false,
      sha256: sha256Hex,
      swarmReadyTimeoutMs: 15_000,
    });
    const report = await (
      await fetcher.fetch({ ...track, webSeedUrl: dead, mirrors: [webseedUrl] })
    ).done;
    expect(report.verified).toBe(true);
    expect(report.sourceMix.webseed).toBeGreaterThan(0);
    // every web-seed byte is credited to the live mirror, none to the dead primary
    const live = new URL(webseedUrl).origin;
    expect(report.webSources?.[live]).toBe(report.sourceMix.webseed);
    expect(report.webSources?.[new URL(dead).origin] ?? 0).toBe(0);
  });

  it('mirrors over plain HTTP: skips a dead primary and a mirror serving the wrong bytes', async () => {
    const fetcher = new TrackFetcher({
      cache: memoryCache(),
      http: createHttpTransport(fetch, { probeTimeoutMs: 1000 }),
      isBlocked: () => false,
      sha256: sha256Hex,
    });
    const h = await fetcher.fetch({
      ...track,
      webSeedUrl: 'http://127.0.0.1:1/song.bin',
      mirrors: [corruptUrl, webseedUrl],
    });
    expect(h.transport).toBe('http');
    expect(h.src).toBe(corruptUrl); // first source that answered
    const r = await h.done;
    expect(r.verified).toBe(true);
    expect(r.integrityRetries).toBe(1); // the corrupt mirror was excluded, the good one verified
  });

  it('a corrupted web seed is detected by piece hashes and never completes', async () => {
    const badTorrent = await makeTorrent(file, { trackers: [announce], webSeedUrl: corruptUrl });
    const c = mkClient();
    const t = c.add(badTorrent, {
      announce: [announce],
      store: (await import('memory-chunk-store')).default,
    });
    let done = false;
    t.once('done', () => (done = true));
    await new Promise((r) => setTimeout(r, 4000));
    expect(done).toBe(false);
    expect(t.progress).toBeLessThan(1);
    t.destroy();
  });

  it('corrupted swarm data is retried from the good origin by TrackFetcher', async () => {
    // Swarm session hands back wrong bytes (as if a piece slipped through); HTTP origin is good.
    const wrong = new Uint8Array(data);
    wrong[10] = (wrong[10] ?? 0) ^ 1;
    const cache: TrackCache & { stored: number } = {
      stored: 0,
      open: async () => null,
      store: async () => {
        cache.stored++;
        return 'cached';
      },
    };
    const fetcher = new TrackFetcher({
      cache,
      swarm: {
        open: async () => ({
          src: 'x',
          ready: Promise.resolve(),
          completed: Promise.resolve(wrong),
          bytes: () => ({ cache: 0, peers: wrong.length, webseed: 0 }),
          destroy() {},
        }),
      },
      http: createHttpTransport(),
      isBlocked: () => false,
      sha256: sha256Hex,
    });
    const report = await (await fetcher.fetch(track)).done;
    expect(report.integrityRetries).toBe(1);
    expect(cache.stored).toBe(1);
  });

  it('tracker scrape reports how many peers hold a song (swarm-derived availability, no database)', async () => {
    // A brand-new torrent, so no earlier test has announced it to this tracker.
    const fresh = join(dir, 'fresh.bin');
    writeFileSync(fresh, randomBytes(200 * 1024));
    const wsUrl = announce.replace('http://', 'ws://').replace('/announce', '');
    const bytes = await makeTorrent(fresh, {
      trackers: [announce, wsUrl],
      webSeedUrl: 'http://127.0.0.1:1/unused',
    });
    const hash = (await parseTorrent(bytes)).infoHash;

    expect((await scrapeTracker(wsUrl, [hash])).seeders.get(hash) ?? 0).toBe(0);
    const seeder = mkClient();
    const t = seeder.add(bytes, { path: dir, announce: [announce, wsUrl] });
    await new Promise((r) => t.once('ready', r));
    await new Promise((r) => setTimeout(r, 1500)); // let it announce as a seeder
    expect((await scrapeTracker(wsUrl, [hash])).seeders.get(hash)).toBeGreaterThanOrEqual(1);
    await new Promise<void>((r) => seeder.destroy(() => r()));
  });
});
