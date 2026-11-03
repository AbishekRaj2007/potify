'use client';
import { create } from 'zustand';
import {
  LobbyNode,
  PublicSwarm,
  publicPeerLimiter,
  type LobbyWire,
  type RateLimiter,
  type SignedManifest,
} from '@swarmplay/core';
import { useCatalog } from '../catalog/store';
import { idbGet, idbPut } from '../p2p/idb';
import { joinLobbyRtc } from '../p2p/rtc';
import { usePublisher } from '../publisher/store';

/**
 * The public swarm: opt-in, one logical lobby for everyone, split into capped rooms (shards) by core's PublicSwarm.
 * Only signed catalogs are traded here (like the nearby lobby, but with stricter limits and an "unverified" label);
 * songs move through the global per-song rooms, so they are not tied to which shard you are in.
 */
export type PublicStatus = 'off' | 'joining' | 'on' | 'error';

interface PublicState {
  status: PublicStatus;
  shard: number | null;
  /** Other devices in the current shard. */
  peers: number;
  error: string | null;
  /** One switch: everything shared on Nearby is also offered to the public swarm. Off by default. */
  shareAll: boolean;
  setShareAll(on: boolean): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
  /** Offer (or stop offering) our own shared songs to the public swarm. Called after a share/unshare and on start. */
  syncOwn(): Promise<void>;
  autoStart(): Promise<void>;
}

const ENABLED_KEY = 'publicSwarmEnabled';
const SHARE_ALL_KEY = 'publicShareAll';
let node: LobbyNode | null = null;
let swarm: PublicSwarm | null = null;
let ownSigned: SignedManifest | null = null;
const limiters = new WeakMap<LobbyWire, RateLimiter>();

export const usePublicSwarm = create<PublicState>((set, get) => ({
  status: 'off',
  shard: null,
  peers: 0,
  error: null,
  shareAll: false,

  async setShareAll(on) {
    set({ shareAll: on });
    await idbPut('settings', SHARE_ALL_KEY, on).catch(() => undefined);
    await usePublisher.getState().setPublicAll(on);
    await get().syncOwn();
  },

  async start() {
    if (get().status === 'joining' || get().status === 'on') return;
    set({ status: 'joining', error: null });
    try {
      const pub = usePublisher.getState();
      await pub.load();
      await useCatalog.getState().load();
      const ownKey = pub.keys?.publicKey;
      set({
        shareAll: (await idbGet<boolean>('settings', SHARE_ALL_KEY).catch(() => false)) === true,
      });
      node = new LobbyNode({
        // Our own public catalog plus public ones we verified, so a late joiner learns songs even if the publisher left.
        getManifests: () =>
          [
            ownSigned,
            ...useCatalog
              .getState()
              .channels.filter((c) => c.public && c.signed)
              .map((c) => c.signed),
          ]
            .filter((m): m is SignedManifest => Boolean(m))
            .slice(0, 20),
        onManifest: (raw, from) => {
          // Strangers: each peer gets a small message budget, so one flooding peer can't keep us busy.
          let limiter = limiters.get(from);
          if (!limiter) limiters.set(from, (limiter = publicPeerLimiter()));
          if (!limiter.take()) return;
          void useCatalog
            .getState()
            .ingestPublic(raw, ownKey)
            .then((r) => {
              if (r.changed) node?.broadcast(raw, from); // pass news on; an unchanged catalog stops here, so it can't loop
            });
        },
        onPeersChanged: () => undefined, // the shard head-count below is what we show
      });
      swarm = new PublicSwarm({
        join: (name) => joinLobbyRtc(name, node as LobbyNode),
        onChange: ({ shard, peers }) => set({ shard, peers, status: 'on' }),
        onError: (e) =>
          set({
            status: 'error',
            error: e instanceof Error ? e.message : 'Could not join the public swarm.',
          }),
      });
      await swarm.start();
      await get().syncOwn();
      await idbPut('settings', ENABLED_KEY, true).catch(() => undefined);
    } catch (e) {
      set({
        status: 'error',
        error: e instanceof Error ? e.message : 'Could not join the public swarm.',
      });
    }
  },

  async stop() {
    await idbPut('settings', ENABLED_KEY, false).catch(() => undefined);
    swarm?.stop();
    swarm = null;
    node = null;
    set({ status: 'off', shard: null, peers: 0, error: null });
  },

  async syncOwn() {
    ownSigned = await usePublisher
      .getState()
      .buildPublicManifest()
      .catch(() => null);
    if (node && ownSigned) node.broadcast(ownSigned);
  },

  async autoStart() {
    if (get().status !== 'off') return;
    if (await idbGet<boolean>('settings', ENABLED_KEY).catch(() => false)) await get().start();
  },
}));
