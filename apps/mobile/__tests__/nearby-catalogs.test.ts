import { webcrypto } from 'node:crypto';
import { generateChannelKeys, signManifest, type ManifestTrack } from '@swarmplay/core';
import {
  MAX_NEARBY_TRACKS,
  deriveNearby,
  ingestNearby,
  type NearbyChannel,
} from '../src/nearby/catalogs';

if (!globalThis.crypto?.subtle)
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });

const track = (n: number, over: Partial<ManifestTrack> = {}): ManifestTrack => ({
  title: `Song ${n}`,
  artist: 'Nearby Band',
  durationS: 100,
  infohash: n.toString(16).padStart(40, '0'),
  sha256: n.toString(16).padStart(64, 'b'),
  sizeBytes: 1000,
  format: 'aac',
  bitrateKbps: 128,
  license: 'CC-BY-4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
  sourceUrl: 'https://example.org/s',
  ...over,
});

type Keys = { publicKey: string; privateKey: string };
const sign = (k: Keys, seq: number, tracks: ManifestTrack[]) =>
  signManifest(
    {
      v: 1,
      channel: { name: `Person ${k.publicKey.slice(0, 4)}`, publicKey: k.publicKey },
      seq,
      updatedAt: '2026-11-17T00:00:00Z',
      tracks,
      blocked: [],
    },
    k.privateKey,
  );

let alice: Keys;
let bob: Keys;
let own: Keys;
const opts = () => ({ ignored: new Set<string>(), ownChannelKey: own.publicKey });

beforeAll(async () => {
  [alice, bob, own] = await Promise.all([
    generateChannelKeys(),
    generateChannelKeys(),
    generateChannelKeys(),
  ]);
});

describe('ingestNearby (trust on first use, with limits)', () => {
  it('accepts a correctly signed catalog under the key it claims', async () => {
    const r = await ingestNearby([], await sign(alice, 1, [track(1)]), opts());
    expect(r.changed).toBe(true);
    expect(r.channels.map((c) => c.tracks.length)).toEqual([1]);
  });

  it('rejects tampering and catalogs signed by someone else', async () => {
    const good = await sign(alice, 1, [track(1)]);
    const tampered = JSON.parse(JSON.stringify(good));
    tampered.manifest.tracks[0].title = 'Changed on the way';
    expect((await ingestNearby([], tampered, opts())).changed).toBe(false);
    const forged = JSON.parse(JSON.stringify(await sign(bob, 1, [track(1)])));
    forged.manifest.channel.publicKey = alice.publicKey;
    expect((await ingestNearby([], forged, opts())).changed).toBe(false);
  });

  it('ignores blocked people, your own channel key, older versions and oversized catalogs', async () => {
    const first = await ingestNearby([], await sign(alice, 5, [track(1)]), opts());
    expect(
      (await ingestNearby(first.channels, await sign(alice, 4, [track(2)]), opts())).changed,
    ).toBe(false);
    expect(
      (await ingestNearby(first.channels, await sign(alice, 6, [track(2)]), opts())).changed,
    ).toBe(true);
    const blocked = { ignored: new Set([bob.publicKey]), ownChannelKey: own.publicKey };
    expect((await ingestNearby([], await sign(bob, 1, [track(3)]), blocked)).changed).toBe(false);
    expect((await ingestNearby([], await sign(own, 1, [track(4)]), opts())).changed).toBe(false);
    const huge = Array.from({ length: MAX_NEARBY_TRACKS + 1 }, (_, i) => track(i + 10));
    expect((await ingestNearby([], await sign(bob, 1, huge), opts())).changed).toBe(false);
  });

  it('drops songs without a license, like the web', async () => {
    const r = await ingestNearby(
      [],
      await sign(alice, 1, [track(1), track(2, { license: 'All-Rights-Reserved' })]),
      opts(),
    );
    expect(r.channels[0]?.tracks.map((t) => t.title)).toEqual(['Song 1']);
  });
});

describe('deriveNearby', () => {
  it('shows one row per song, counts sharers, and honours the channel blocklist', async () => {
    let chans: NearbyChannel[] = [];
    chans = (await ingestNearby(chans, await sign(alice, 1, [track(1), track(2)]), opts()))
      .channels;
    chans = (await ingestNearby(chans, await sign(bob, 1, [track(1), track(3)]), opts())).channels;
    const blockedSha = track(3).sha256;
    const inChannel = new Set([track(2).infohash]);
    const v = deriveNearby(chans, new Set([blockedSha]), inChannel);
    expect(v.tracks.map((t) => t.title)).toEqual(['Song 1']); // 2 is in your channel, 3 is blocked
    expect(v.sharers[track(1).infohash]).toBe(2);
    expect(v.ids[track(3).infohash]).toBeUndefined(); // a blocked song can never be fetched
    expect(v.publishers).toHaveLength(2);
  });
});
