import type { AddressInfo } from 'node:net';
import WebTorrent, { type Torrent } from 'webtorrent';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  LobbyNode,
  generateChannelKeys,
  lobbyTorrentName,
  roomIdFromAddress,
  signManifest,
  verifyManifest,
  type LobbyWire,
  type Manifest,
  type SignedManifest,
} from '@swarmplay/core';
import { startTracker } from '../src/tracker';

/**
 * The nearby lobby against REAL WebTorrent: two clients that only know the room name (derived from a
 * network address) find each other through the tracker, and one receives the other's SIGNED catalog
 * over the wire extension. Nothing is hosted anywhere.
 */
const opts = { dht: false, lsd: false, natUpnp: false, natPmp: false, utp: false } as const;
let tracker: Awaited<ReturnType<typeof startTracker>>;
let announce: string;
const clients: WebTorrent[] = [];

beforeAll(async () => {
  tracker = await startTracker(0);
  announce = `http://127.0.0.1:${(tracker.http?.address() as AddressInfo).port}/announce`;
});
afterAll(async () => {
  await Promise.all(
    clients.filter((c) => !c.destroyed).map((c) => new Promise<void>((r) => c.destroy(() => r()))),
  );
  await new Promise<void>((r) => tracker.close(() => r()));
});

/** Join a lobby: every device seeds the same tiny torrent, so they all derive the same infohash. */
async function joinLobby(
  room: string,
  node: LobbyNode,
): Promise<{ client: WebTorrent; torrent: Torrent }> {
  const client = new WebTorrent(opts);
  clients.push(client);
  const torrent = client.seed(new Uint8Array([1]), {
    name: lobbyTorrentName(room),
    announce: [announce],
  });
  (torrent as unknown as { on(e: 'wire', cb: (w: LobbyWire) => void): void }).on('wire', (w) =>
    node.attach(w),
  );
  await new Promise((r) => torrent.once('ready', r));
  return { client, torrent };
}

const signedFor = async (
  keys: { publicKey: string; privateKey: string },
  title: string,
): Promise<SignedManifest> => {
  const m: Manifest = {
    v: 1,
    channel: { name: 'Alice', publicKey: keys.publicKey },
    seq: 1,
    updatedAt: '2026-01-01T00:00:00Z',
    blocked: [],
    tracks: [
      {
        title,
        artist: 'A',
        durationS: 10,
        infohash: 'a'.repeat(40),
        sha256: 'b'.repeat(64),
        sizeBytes: 1000,
        format: 'aac',
        bitrateKbps: 128,
        license: 'CC0',
        licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        sourceUrl: 'https://example.org/s',
      },
    ],
  };
  return signManifest(m, keys.privateKey);
};

describe('nearby lobby (real WebTorrent)', () => {
  it('two devices on the same "network" meet and exchange a signed catalog; a stranger on another network never sees it', async () => {
    const room = await roomIdFromAddress('203.0.113.7');
    const keys = await generateChannelKeys();
    const alice = await signedFor(keys, 'Alice Song');

    const received: unknown[] = [];
    const aliceNode = new LobbyNode({ getManifests: () => [alice], onManifest: () => undefined });
    const bobNode = new LobbyNode({ getManifests: () => [], onManifest: (m) => received.push(m) });
    await joinLobby(room, aliceNode);
    await joinLobby(room, bobNode);

    // A device in a DIFFERENT room (another network) is listening too.
    const strangerGot: unknown[] = [];
    await joinLobby(
      await roomIdFromAddress('198.51.100.9'),
      new LobbyNode({ getManifests: () => [], onManifest: (m) => strangerGot.push(m) }),
    );

    const deadline = Date.now() + 25_000;
    while (received.length === 0 && Date.now() < deadline)
      await new Promise((r) => setTimeout(r, 200));
    expect(received.length).toBeGreaterThan(0);

    // What arrived is verifiable with the publisher's key, and the song is listed with its license.
    const v = await verifyManifest(received[0], keys.publicKey);
    expect(v.ok && v.value.tracks[0]?.title).toBe('Alice Song');
    expect(bobNode.peerCount).toBeGreaterThanOrEqual(1);
    expect(strangerGot).toEqual([]);
  });
});
