'use client';
import { create } from 'zustand';
import type { CatalogTrack } from '@swarmplay/core';
import { idbAll, idbDelete, idbPut } from '../p2p/idb';

/**
 * Songs the person hearted. A snapshot of the song is kept (not just its id), so the Liked page and the recommender
 * still know its title and artist when the song is not in any catalog right now (a nearby song whose sharer left, a
 * file from your own folder). Stored on this device only, like everything about listening.
 */
export interface LikedSong {
  at: number;
  track: CatalogTrack;
}

interface LikesState {
  loaded: boolean;
  /** infohash -> the liked song. */
  likes: Record<string, LikedSong>;
  load(): Promise<void>;
  /** Hearts or un-hearts a song; resolves to whether it is liked afterwards. */
  toggle(track: CatalogTrack): Promise<boolean>;
}

export const useLikes = create<LikesState>((set, get) => ({
  loaded: false,
  likes: {},

  async load() {
    if (get().loaded) return;
    const rows = await idbAll<LikedSong>('likes').catch(() => [] as LikedSong[]);
    const likes: Record<string, LikedSong> = {};
    for (const r of rows) if (r?.track?.infohash) likes[r.track.infohash] = r;
    set({ loaded: true, likes: { ...likes, ...get().likes } });
  },

  async toggle(track) {
    const key = track.infohash;
    const current = get().likes;
    if (current[key]) {
      const { [key]: _gone, ...rest } = current;
      set({ likes: rest }); // show the change at once; storage follows
      await idbDelete('likes', key).catch(() => undefined);
      return false;
    }
    const liked: LikedSong = { at: Date.now(), track };
    set({ likes: { ...current, [key]: liked } });
    await idbPut('likes', key, liked).catch(() => undefined);
    return true;
  },
}));

/** Whether one song is hearted (re-renders only when that changes). */
export const useIsLiked = (infohash: string): boolean =>
  useLikes((s) => Boolean(s.likes[infohash]));

/** The liked songs, newest first. */
export const likedTracks = (likes: Record<string, LikedSong>): CatalogTrack[] =>
  Object.values(likes)
    .sort((a, b) => b.at - a.at)
    .map((l) => l.track);
