import { create } from 'zustand';
import type { CatalogTrack } from '@swarmplay/core';
import { buildQueue, type PlayerTrack } from './source';

/**
 * Player state (the web's lib/player/store.ts): the queue and what is playing. The actual audio comes from one
 * hidden <Video> in the app root (src/player/AudioEngine.tsx), the phone's equivalent of the web's <audio> element in
 * the root layout, so playback survives switching tabs.
 */
interface PlayerState {
  queue: PlayerTrack[];
  index: number;
  paused: boolean;
  buffering: boolean;
  position: number;
  duration: number;
  error: string | null;
  /** Bumped on every explicit seek so the engine can apply it once. */
  seekTo: { at: number; n: number } | null;
  playFrom(
    tracks: readonly CatalogTrack[],
    startId: string,
    localPathOf: (t: CatalogTrack) => string | null,
  ): boolean;
  toggle(): void;
  next(): void;
  previous(): void;
  seek(seconds: number): void;
  // called by the engine
  onProgress(position: number): void;
  onLoad(duration: number): void;
  onBuffer(buffering: boolean): void;
  onEnd(): void;
  onError(message: string): void;
}

export const usePlayer = create<PlayerState>((set, get) => ({
  queue: [],
  index: 0,
  paused: true,
  buffering: false,
  position: 0,
  duration: 0,
  error: null,
  seekTo: null,

  playFrom(tracks, startId, localPathOf) {
    const { queue, startIndex } = buildQueue(tracks, startId, localPathOf);
    if (queue.length === 0) return false;
    set({ queue, index: startIndex, paused: false, position: 0, duration: 0, error: null });
    return true;
  },
  toggle() {
    if (get().queue.length > 0) set({ paused: !get().paused });
  },
  next() {
    const { index, queue } = get();
    if (index + 1 < queue.length) set({ index: index + 1, position: 0, duration: 0, error: null });
    else set({ paused: true }); // end of the queue
  },
  previous() {
    const { index, position } = get();
    // Like every player: after a few seconds, "previous" restarts the song.
    if (position > 3 || index === 0) get().seek(0);
    else set({ index: index - 1, position: 0, duration: 0, error: null });
  },
  seek(seconds) {
    set({ seekTo: { at: Math.max(0, seconds), n: (get().seekTo?.n ?? 0) + 1 }, position: seconds });
  },

  onProgress: (position) => set({ position }),
  onLoad: (duration) => set({ duration, buffering: false }),
  onBuffer: (buffering) => set({ buffering }),
  onEnd() {
    get().next();
  },
  onError(message) {
    // Skip a song that cannot play instead of stopping the whole queue.
    set({ error: message });
    get().next();
  },
}));

export const currentTrack = (s: Pick<PlayerState, 'queue' | 'index'>): PlayerTrack | undefined =>
  s.queue[s.index];
