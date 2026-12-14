'use client';
import {
  canServe,
  type CacheManager,
  type CatalogTrack,
  type PresenceInputs,
  type Settings,
} from '@swarmplay/core';
import { blobName } from './cache-storage';
import { getBlobStore } from './blob-store';
import { blobChunkStoreFor } from './blob-chunk-store';
import { idbAll, idbGet, idbPut } from './idb';
import { loadTorrentBytes } from './browser-transport';
import { publicEnv } from '../env';
import { linkOf } from './peer-locality';
import { RtcSeeder } from './rtc';
import { getWebTorrentClient, peekWebTorrentClient } from './swarm-client';

const monthKey = (d = new Date()) =>
  `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;

interface Usage {
  month: string;
  uploadedBytes: number;
}

/**
 * Seeds complete cached tracks to other peers, but only while the seeding rules hold (plan.md section 6):
 * enabled, tab visible or audio playing, under the monthly cap, not saveData. When any rule fails the
 * seeded torrents are removed ("destroy upload slots") and only downloading continues.
 *
 * Files are served straight from the cache Blob via a custom chunk store (blob-chunk-store.ts), so
 * seeding costs no extra RAM or disk.
 */
export class SeedingController {
  private seeding = new Set<string>();
  /** The torrent-free path: serves the same cached songs over Nostr-introduced WebRTC (see rtc.ts). */
  private readonly rtc = new RtcSeeder();
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastUploaded = 0;
  private usage: Usage = { month: monthKey(), uploadedBytes: 0 };
  private busy: Promise<void> = Promise.resolve();
  private inputs: PresenceInputs | null = null;
  private settings: Settings | null = null;
  /** Called when the monthly cap status flips, so presence can drop to `idle`. */
  onCapChange?: (underCap: boolean) => void;
  private underCap = true;

  constructor(private readonly cm: CacheManager) {}

  async init(): Promise<void> {
    const stored = await idbGet<Usage>('settings', 'usage').catch(() => undefined);
    if (stored && stored.month === monthKey()) this.usage = stored;
    this.timer = setInterval(() => void this.tick(), 10_000);
  }

  get uploadedThisMonth(): number {
    return this.usage.uploadedBytes;
  }
  get seedingCount(): number {
    return this.seeding.size;
  }
  isSeeding(infohash: string): boolean {
    return this.seeding.has(infohash);
  }

  /** Re-evaluate what should be seeded. Calls are serialized. */
  apply(inputs: PresenceInputs, settings: Settings): Promise<void> {
    this.inputs = inputs;
    this.settings = settings;
    this.busy = this.busy
      .then(() => this.applyNow())
      .catch((e) => console.warn('[seeding]', e instanceof Error ? e.message : e));
    return this.busy;
  }

  private async applyNow(): Promise<void> {
    const inputs = this.inputs;
    const settings = this.settings;
    if (!inputs || !settings) return;
    const allowed = canServe(inputs) && settings.helpNetwork;
    if (!allowed) {
      await this.unseedAll();
      return;
    }
    const complete = this.cm.list().filter((t) => t.complete);
    // Nothing cached to offer yet: don't pay for loading WebTorrent (and the worker) at page load.
    // It is loaded on first play, or when there is something to seed.
    if (complete.length === 0 && this.seeding.size === 0) return;
    const client = await getWebTorrentClient();
    client.throttleUpload(settings.maxUploadBytesPerSec);
    for (const t of complete) {
      if (this.seeding.has(t.infohash)) continue;
      const meta = await idbGet<CatalogTrack>('local_meta', t.infohash);
      if (meta) await this.seedOne(meta);
    }
    // Drop torrents whose cache entry was evicted.
    for (const h of [...this.seeding]) if (!this.cm.has(h)) await this.unseed(h);
    for (const h of this.rtc.held()) if (!this.cm.has(h)) await this.rtc.stop(h);
  }

  /** Seed one cached track (called after a fetch completes and after reload). */
  async seedOne(track: CatalogTrack): Promise<void> {
    if (this.seeding.has(track.infohash) || !this.cm.has(track.infohash)) return;
    const blob = await (await getBlobStore()).read(blobName(track.infohash));
    if (!blob) return;
    // Offer it over the torrent-free path too, so devices behind a tracker-blocking firewall can still get it.
    void this.rtc.serve(track.infohash, async () =>
      (await getBlobStore()).read(blobName(track.infohash)),
    );
    const client = await getWebTorrentClient();
    // A just-finished download may still be tearing down its in-memory session: wait for it to go.
    for (let i = 0; i < 20; i++) {
      const existing = await client.get(track.infohash);
      if (!existing) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    if (await client.get(track.infohash)) return;
    // Songs shared nearby/publicly may have no .torrent we can load: the peer-to-peer path above already serves them.
    const bytes = await loadTorrentBytes(track).catch(() => null);
    if (!bytes) return;
    client.add(bytes, {
      store: blobChunkStoreFor(blob),
      // The bytes were SHA-256 verified before being cached, so skip re-hashing every piece.
      skipVerify: true,
      announce: publicEnv.trackers,
      storeCacheSlots: 0,
    });
    this.seeding.add(track.infohash);
  }

  /** After a successful fetch+cache, start seeding the new track if the rules allow. */
  async onCached(infohash: string): Promise<void> {
    const inputs = this.inputs;
    const settings = this.settings;
    if (!inputs || !settings || !(canServe(inputs) && settings.helpNetwork)) return;
    const meta = await idbGet<CatalogTrack>('local_meta', infohash);
    if (meta) await this.seedOne(meta);
  }

  async unseed(infohash: string): Promise<void> {
    this.seeding.delete(infohash);
    await this.rtc.stop(infohash);
    const client = await peekWebTorrentClient();
    await client?.remove(infohash).catch(() => undefined);
  }

  async unseedAll(): Promise<void> {
    for (const h of [...this.seeding]) await this.unseed(h);
    await this.rtc.stopAll();
  }

  /** Account uploaded bytes against the monthly cap (persisted so a reload can't reset it). */
  private async tick(): Promise<void> {
    const clientP = peekWebTorrentClient();
    const client = clientP ? await clientP : null;
    const total = (client?.torrents.reduce((n, t) => n + t.uploaded, 0) ?? 0) + this.rtc.uploaded;
    const delta = Math.max(0, total - this.lastUploaded);
    this.lastUploaded = total;
    if (monthKey() !== this.usage.month) this.usage = { month: monthKey(), uploadedBytes: 0 };
    this.usage.uploadedBytes += delta;
    if (delta > 0) await idbPut('settings', 'usage', this.usage).catch(() => undefined);
    const cap = this.settings?.monthlyUploadCapBytes ?? Infinity;
    const under = this.usage.uploadedBytes < cap;
    if (under !== this.underCap) {
      this.underCap = under;
      this.onCapChange?.(under);
    }
  }

  async heldInfohashes(): Promise<string[]> {
    return this.cm
      .list()
      .filter((t) => t.complete)
      .map((t) => t.infohash);
  }

  /** Dev debug panel data. */
  async debugSnapshot() {
    const client = await peekWebTorrentClient();
    if (!client) return null;
    return {
      uploadSpeed: client.uploadSpeed,
      downloadSpeed: client.downloadSpeed,
      torrents: client.torrents.map((t) => ({
        infohash: t.infoHash,
        progress: t.progress,
        peers: t.numPeers,
        wires: t.wires.map((w) => ({
          type: w.type ?? 'peer',
          down: w.downloaded,
          up: w.uploaded,
          downSpeed: w.downloadSpeed(),
          upSpeed: w.uploadSpeed(),
          link: linkOf(w),
        })),
        pieces: t.pieces.map((_, i) => t.bitfield.get(i)),
      })),
    };
  }

  destroy(): void {
    if (this.timer) clearInterval(this.timer);
  }
}

export const _allLocalMeta = () => idbAll<CatalogTrack>('local_meta');
