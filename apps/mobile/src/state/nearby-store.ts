import { create } from 'zustand';
import type { CatalogTrack } from '@swarmplay/core';

/** The Nearby lobby (filled in by src/nearby/lobby.ts): songs shared by people on the same network. */
export type LobbyStatus = 'off' | 'finding' | 'joining' | 'on' | 'error';

interface NearbyState {
  status: LobbyStatus;
  error: string | null;
  /** Short, non-reversible label of the room (never the address itself). */
  room: string | null;
  peers: number;
  tracks: CatalogTrack[];
  /** infohash -> listed by someone nearby */
  ids: Record<string, true>;
  /** infohash -> how many different people share it */
  sharers: Record<string, number>;
  /** People whose catalogs we hold (trust on first use), for Forget / Block. */
  publishers: Array<{ publicKey: string; name: string }>;
}

export const useNearby = create<NearbyState>(() => ({
  status: 'off',
  error: null,
  room: null,
  peers: 0,
  tracks: [],
  ids: {},
  sharers: {},
  publishers: [],
}));
