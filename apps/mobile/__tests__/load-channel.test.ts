import { webcrypto } from 'node:crypto';
import {
  generateChannelKeys,
  signManifest,
  type Manifest,
  type ManifestTrack,
  type SignedManifest,
} from '@swarmplay/core';
import { loadChannel, type SnapshotStore } from '../src/catalog/load-channel';

if (!globalThis.crypto?.subtle)
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });

const track = (n: number, over: Partial<ManifestTrack> = {}): ManifestTrack => ({
  title: `Song ${n}`,
  artist: 'Artist',
  durationS: 120,
  infohash: n.toString(16).padStart(40, '0'),
  sha256: n.toString(16).padStart(64, '0'),
  sizeBytes: 1_000_000,
  format: 'flac',
  bitrateKbps: 900,
  license: 'CC-BY-4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
  sourceUrl: 'https://example.org/song',
  webSeedUrl: `https://example.org/audio/${n}.flac`,
  ...over,
});

let keys: { publicKey: string; privateKey: string };
let other: { publicKey: string; privateKey: string };
const sign = (seq: number, tracks: ManifestTrack[], k = keys) =>
  signManifest(
    {
      v: 1,
      channel: { name: 'Test', publicKey: k.publicKey },
      seq,
      updatedAt: '2026-11-17T00:00:00Z',
      tracks,
      blocked: [],
    } satisfies Manifest,
    k.privateKey,
  );

const memoryStore = (initial: string | null = null): SnapshotStore & { value: string | null } => {
  const s = {
    value: initial,
    read: async () => s.value,
    write: async (json: string) => {
      s.value = json;
    },
  };
  return s;
};

const serve = (body: unknown, status = 200): typeof fetch =>
  (async () =>
    ({ ok: status < 400, status, json: async () => body }) as Response) as unknown as typeof fetch;
const offline: typeof fetch = (async () => {
  throw new Error('Network request failed');
}) as unknown as typeof fetch;

const source = () => ({
  manifestUrl: 'https://example.org/catalog/default.json',
  publicKey: keys.publicKey,
});

beforeAll(async () => {
  keys = await generateChannelKeys();
  other = await generateChannelKeys();
});

describe('loadChannel', () => {
  it('accepts a catalog signed by the pinned key and saves it for offline use', async () => {
    const store = memoryStore();
    const r = await loadChannel(source(), {
      fetchFn: serve(await sign(5, [track(1), track(2)])),
      store,
      timeoutMs: 1000,
    });
    expect(r.ok && r.value).toMatchObject({ from: 'network', seq: 5, notice: null });
    expect(r.ok && r.value.tracks.map((t) => t.title)).toEqual(['Song 1', 'Song 2']);
    expect(store.value).not.toBeNull();
  });

  it('rejects a catalog signed by another key, even if it claims the pinned one', async () => {
    const forged = (await sign(5, [track(1)], other)) as SignedManifest;
    forged.manifest.channel.publicKey = keys.publicKey;
    const r = await loadChannel(source(), {
      fetchFn: serve(forged),
      store: memoryStore(),
      timeoutMs: 1000,
    });
    expect(r.ok).toBe(false);
  });

  it('rejects a tampered catalog and keeps showing the saved one', async () => {
    const good = await sign(5, [track(1)]);
    const tampered = JSON.parse(JSON.stringify(good));
    tampered.manifest.tracks[0].webSeedUrl = 'https://evil.example/x.flac';
    const r = await loadChannel(source(), {
      fetchFn: serve(tampered),
      store: memoryStore(JSON.stringify(good)),
      timeoutMs: 1000,
    });
    expect(r.ok && r.value.from).toBe('saved');
    expect(r.ok && r.value.tracks[0]?.webSeedUrl).toBe('https://example.org/audio/1.flac');
    expect(r.ok && r.value.notice).toMatch(/signature/);
  });

  it('never goes back to an older catalog (rollback)', async () => {
    const newer = await sign(9, [track(1), track(2)]);
    const older = await sign(3, [track(1)]);
    const r = await loadChannel(source(), {
      fetchFn: serve(older),
      store: memoryStore(JSON.stringify(newer)),
      timeoutMs: 1000,
    });
    expect(r.ok && r.value).toMatchObject({ from: 'saved', seq: 9 });
    expect(r.ok && r.value.notice).toMatch(/older version/);
  });

  it('works offline from the saved copy, and says so when there is none', async () => {
    const saved = JSON.stringify(await sign(4, [track(1)]));
    const r = await loadChannel(source(), {
      fetchFn: offline,
      store: memoryStore(saved),
      timeoutMs: 1000,
    });
    expect(r.ok && r.value.from).toBe('saved');
    const none = await loadChannel(source(), {
      fetchFn: offline,
      store: memoryStore(),
      timeoutMs: 1000,
    });
    expect(none.ok).toBe(false);
    expect(!none.ok && none.message).toMatch(/connection/);
  });

  it('re-verifies the saved copy: an edited file on the device is ignored', async () => {
    const saved = JSON.parse(JSON.stringify(await sign(4, [track(1)])));
    saved.manifest.tracks[0].title = 'Edited on the device';
    const r = await loadChannel(source(), {
      fetchFn: offline,
      store: memoryStore(JSON.stringify(saved)),
      timeoutMs: 1000,
    });
    expect(r.ok).toBe(false);
  });

  it('gives up after the timeout instead of hanging', async () => {
    const hang: typeof fetch = ((_: unknown, init?: RequestInit) =>
      new Promise((_r, reject) =>
        init?.signal?.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
        ),
      )) as unknown as typeof fetch;
    const r = await loadChannel(source(), { fetchFn: hang, store: memoryStore(), timeoutMs: 20 });
    expect(r.ok).toBe(false);
  });

  it('drops songs without a license, as the web app does', async () => {
    const r = await loadChannel(source(), {
      fetchFn: serve(await sign(5, [track(1, { license: 'All-Rights-Reserved' }), track(2)])),
      store: memoryStore(),
      timeoutMs: 1000,
    });
    expect(r.ok && r.value.tracks.map((t) => t.title)).toEqual(['Song 2']);
  });
});
