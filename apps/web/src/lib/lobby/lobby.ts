'use client';
import { create } from 'zustand';
import {
  LobbyNode,
  lobbyTorrentName,
  roomIdFromAddress,
  type LobbyWire,
  type SignedManifest,
} from '@swarmplay/core';
import { publicEnv } from '../env';
import { useCatalog } from '../catalog/store';
import { idbGet, idbPut } from '../p2p/idb';
import { getWebTorrentClient } from '../p2p/swarm-client';
import type { WtTorrent } from '../p2p/wt-types';
import { usePublisher } from '../publisher/store';
import { getPublicIPv4 } from './address';

/**
 * The nearby lobby: join a tiny swarm named after this network, then trade signed catalogs with whoever else is in it.
 * Songs themselves move with the normal swarm path (by torrent id), device to device. Nothing is hosted anywhere.
 */
export type LobbyStatus = 'off' | 'finding' | 'joining' | 'on' | 'error';

interface LobbyState {
  status: LobbyStatus;
  error: string | null;
  /** Short, non-reversible label of the room (never the address itself). */
  room: string | null;
  peers: number;
  /** How many of the configured trackers this network lets us reach (null until checked). */
  trackers: { reachable: number; total: number } | null;
  start(): Promise<void>;
  stop(): Promise<void>;
  /** After sharing or un-sharing a song: sign a newer catalog and push it to everyone connected. */
  publishOwn(): Promise<void>;
  autoStart(): Promise<void>;
}

let node: LobbyNode | null = null;
let torrent: WtTorrent | null = null;
let ownSigned: SignedManifest | null = null;

/** Can this network reach the trackers that introduce devices? Some networks (schools, offices) filter them. */
function probeTrackers(timeoutMs = 7000): Promise<{ reachable: number; total: number }> {
  const urls = publicEnv.trackers.filter((t) => t.startsWith('ws'));
  return Promise.all(
    urls.map(
      (u) =>
        new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => resolve(false), timeoutMs);
          try {
            const ws = new WebSocket(u);
            ws.onopen = () => {
              clearTimeout(timer);
              ws.close();
              resolve(true);
            };
            ws.onerror = () => {
              clearTimeout(timer);
              resolve(false);
            };
          } catch {
            clearTimeout(timer);
            resolve(false);
          }
        }),
    ),
  ).then((r) => ({ reachable: r.filter(Boolean).length, total: urls.length }));
}

export const useLobby = create<LobbyState>((set, get) => ({
  status: 'off',
  error: null,
  room: null,
  peers: 0,
  trackers: null,

  async start() {
    if (get().status === 'finding' || get().status === 'joining' || get().status === 'on') return;
    set({ status: 'finding', error: null });
    const address = await getPublicIPv4();
    if (!address) {
      set({
        status: 'error',
        error:
          "Couldn't tell which network you are on (blocked, offline, or IPv6 only). The nearby lobby needs that to find the other devices.",
      });
      return;
    }
    try {
      set({ status: 'joining' });
      const roomId = await roomIdFromAddress(address);
      const pub = usePublisher.getState();
      await pub.load();
      await useCatalog.getState().load();
      const ownKey = pub.keys?.publicKey;

      node = new LobbyNode({
        // Our own catalog plus everything verified from others, so a late joiner learns about songs even if the publisher left.
        getManifests: () =>
          [
            ownSigned,
            ...useCatalog
              .getState()
              .channels.filter((c) => c.lobby && c.signed)
              .map((c) => c.signed),
          ]
            .filter((m): m is SignedManifest => Boolean(m))
            .slice(0, 20),
        onManifest: (raw, from) => {
          void useCatalog
            .getState()
            .ingestNearby(raw, ownKey)
            .then((r) => {
              if (r.changed) node?.broadcast(raw, from); // pass news along; a catalog that isn't newer stops here, so it can't loop
            });
        },
        onPeersChanged: (n) => set({ peers: n }),
      });
      const client = await getWebTorrentClient();
      // Every device seeds the same 1-byte torrent, so they all derive the same swarm id and find each other via the tracker.
      torrent = client.seed(new Uint8Array([1]), {
        name: lobbyTorrentName(roomId),
        announce: publicEnv.trackers,
      });
      (torrent as unknown as { on(e: 'wire', cb: (w: LobbyWire) => void): void }).on('wire', (w) =>
        node?.attach(w),
      );
      ownSigned = await pub.buildNearbyManifest().catch(() => null);
      set({ status: 'on', room: roomId.slice(0, 6), peers: 0, trackers: null });
      void probeTrackers().then((trackers) => set({ trackers }));
      await idbPut('settings', 'lobbyEnabled', true).catch(() => undefined);
    } catch (e) {
      set({ status: 'error', error: e instanceof Error ? e.message : 'Could not join the lobby.' });
    }
  },

  async stop() {
    await idbPut('settings', 'lobbyEnabled', false).catch(() => undefined);
    const client = await getWebTorrentClient().catch(() => null);
    if (client && torrent) await client.remove(torrent.infoHash).catch(() => undefined);
    node = null;
    torrent = null;
    set({ status: 'off', peers: 0, room: null, error: null, trackers: null });
  },

  async publishOwn() {
    if (!node) return;
    ownSigned = await usePublisher.getState().buildNearbyManifest();
    if (ownSigned) node.broadcast(ownSigned);
  },

  async autoStart() {
    if (get().status !== 'off') return;
    if (await idbGet<boolean>('settings', 'lobbyEnabled').catch(() => false)) await get().start();
  },
}));
