import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import WebTorrent from 'webtorrent';
import {
  emptyBytesBySource,
  mimeForFileName,
  sourceKey,
  type BytesByHost,
  type BytesBySource,
  type CatalogTrack,
  type Transport,
  type TrackSession,
} from '@swarmplay/core';

/**
 * Node implementation of core's `Transport` over a real WebTorrent swarm. The browser has its own
 * adapter (apps/web), but this one lets the integration tests exercise TrackFetcher against real
 * peers and a real web seed in CI, instead of mocking WebTorrent (CLAUDE.md testing expectations).
 */
export interface NodeTransportOptions {
  client: WebTorrent;
  /** Where to fetch the .torrent bytes: defaults to track.torrentUrl. */
  loadTorrent?: (track: CatalogTrack) => Promise<Uint8Array>;
  trackers?: string[];
}

/**
 * Which web seed URL a wire belongs to. WebTorrent keeps that only in the torrent's internal peer list (`_peers`,
 * keyed by the URL for web seeds), not on the wire, so we look it up there. Best effort: if a WebTorrent upgrade
 * renames that private field, bytes are credited to "unknown" instead of failing.
 */
function webSeedHost(torrent: unknown, wire: unknown): string {
  const peers = (torrent as { _peers?: unknown })._peers;
  if (peers instanceof Map)
    for (const p of peers.values() as Iterable<{ type?: string; id?: string; wire?: unknown }>)
      if (p.type === 'webSeed' && p.wire === wire && typeof p.id === 'string')
        return sourceKey(p.id) ?? p.id;
  return 'unknown';
}

export function createNodeSwarmTransport(opts: NodeTransportOptions): Transport {
  return {
    async open(track, { signal }): Promise<TrackSession> {
      const torrentBytes = opts.loadTorrent
        ? await opts.loadTorrent(track)
        : new Uint8Array(await (await fetch(track.torrentUrl as string, { signal })).arrayBuffer());
      const torrent = opts.client.add(torrentBytes, {
        // In-memory only: the Node test client never writes the library to disk.
        store: (await import('memory-chunk-store')).default,
        announce: opts.trackers,
      });
      let server: Server | null = null;
      const ready = new Promise<void>((resolve, reject) => {
        torrent.once('error', reject);
        torrent.once('ready', () => {
          // Sequential: playback needs the start of the file first.
          torrent.critical(0, Math.min(torrent.pieces.length - 1, 3));
          resolve();
        });
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
      const completed = new Promise<Uint8Array>((resolve, reject) => {
        torrent.once('error', reject);
        torrent.once('done', async () => {
          const file = torrent.files[0];
          if (!file) return reject(new Error('empty torrent'));
          resolve(new Uint8Array(await file.arrayBuffer()));
        });
      });
      completed.catch(() => undefined);
      ready.catch(() => undefined);

      // A local HTTP URL is the Node analog of the browser's service-worker stream URL.
      let src = '';
      await new Promise<void>((resolve) => {
        server = createServer(async (_req, res) => {
          const file = torrent.files[0];
          if (!file) return res.writeHead(404).end();
          res.writeHead(200, {
            'content-type': mimeForFileName(file.name),
            'content-length': file.length,
          });
          res.end(Buffer.from(await file.arrayBuffer()));
        }).listen(0, '127.0.0.1', () => {
          src = `http://127.0.0.1:${(server?.address() as AddressInfo).port}/`;
          resolve();
        });
      });

      return {
        src,
        ready,
        completed,
        bytes(): BytesBySource {
          // Torrent#received counts all downloaded bytes; web-seed (HTTP) bytes arrive as "wires" of type webSeed.
          const webseed = torrent.wires
            .filter((w) => w.type === 'webSeed')
            .reduce((n, w) => n + w.downloaded, 0);
          return {
            ...emptyBytesBySource(),
            webseed,
            peers: Math.max(0, torrent.downloaded - webseed),
          };
        },
        webBytes(): BytesByHost {
          const out: BytesByHost = {};
          for (const w of torrent.wires) {
            if (w.type !== 'webSeed') continue;
            const host = webSeedHost(torrent, w);
            out[host] = (out[host] ?? 0) + w.downloaded;
          }
          return out;
        },
        destroy() {
          server?.close();
          torrent.destroy();
        },
      };
    },
  };
}
