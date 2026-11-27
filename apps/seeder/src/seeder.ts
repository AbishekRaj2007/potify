import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import WebTorrent, { type Torrent } from 'webtorrent';
import type { SeederConfig } from './config';
import { readSeed } from './seed-file';

/**
 * Headless always-on seeder: holds the base library so the swarm is never empty (plan.md section 3).
 * It adds each catalog .torrent with the audio directory as the storage path. WebTorrent verifies
 * the existing files once on startup, then serves them.
 */
export class Seeder {
  readonly client: WebTorrent;
  private readonly seeding = new Map<string, Torrent>();

  constructor(
    private readonly cfg: SeederConfig,
    client?: WebTorrent,
  ) {
    this.client =
      client ??
      new WebTorrent({
        uploadLimit: cfg.uploadLimitBytesPerSec,
        dht: false,
        lsd: false,
        natUpnp: false,
        natPmp: false,
        // Only when STUN_URLS is set; otherwise WebTorrent's defaults (public STUN servers) apply as before.
        ...(cfg.stunUrls
          ? {
              tracker: {
                rtcConfig: {
                  iceServers: cfg.stunUrls.length ? [{ urls: cfg.stunUrls }] : [],
                },
              },
            }
          : {}),
      });
    this.client.on('error', (err) => console.error('[seeder] client error', err));
  }

  has(infohash: string): boolean {
    return this.seeding.has(infohash);
  }

  /** Seed one file (from a .torrent buffer + the directory holding the file). Resolves once verified. */
  addTorrent(torrentFile: Uint8Array, dir: string): Promise<Torrent> {
    return new Promise((resolve, reject) => {
      const t = this.client.add(torrentFile, { path: dir, announce: this.cfg.trackers });
      t.once('error', reject);
      t.once('ready', () => {
        this.seeding.set(t.infoHash, t);
        resolve(t);
      });
    });
  }

  /** Seed the whole base library listed in catalog/seed.json. Missing files are reported, not fatal. */
  async seedLibrary(): Promise<{ seeding: number; missing: string[] }> {
    const seed = readSeed(this.cfg.seedJson);
    const missing: string[] = [];
    let seeding = 0;
    for (const t of seed.tracks) {
      const file = basename(t.file);
      const torrentPath = join(this.cfg.torrentsDir, `${file}.torrent`);
      if (!existsSync(torrentPath) || !existsSync(join(this.cfg.libraryDir, file))) {
        missing.push(file);
        continue;
      }
      const torrent = await this.addTorrent(
        new Uint8Array(readFileSync(torrentPath)),
        this.cfg.libraryDir,
      );
      if (t.infohash && torrent.infoHash !== t.infohash) {
        console.warn(
          `[seeder] ${file}: infohash ${torrent.infoHash} differs from catalog ${t.infohash}; run pnpm catalog:build`,
        );
      }
      seeding++;
    }
    return { seeding, missing };
  }

  stats() {
    return this.client.torrents.map((t) => ({
      infohash: t.infoHash,
      name: t.name,
      peers: t.numPeers,
      uploaded: t.uploaded,
      done: t.done,
    }));
  }

  destroy(): Promise<void> {
    return new Promise((resolve) => this.client.destroy(() => resolve()));
  }
}
