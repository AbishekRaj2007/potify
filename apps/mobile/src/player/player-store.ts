import { create } from 'zustand';
import { MIN_COUNTED_PLAY_MS, recommend, type CatalogTrack } from '@swarmplay/core';
import { useSound } from '../state/sound-store';
import { useTaste } from '../state/taste-store';
import { noteSourceFailed, rankHttps } from './source-health';
import { buildQueue, type PlayerTrack } from './source';

/**
 * Player state (the web's lib/player/store.ts): the queue and what is playing. The actual audio comes from one
 * hidden <Video> in the app root (src/player/AudioEngine.tsx), the phone's equivalent of the web's <audio> element in
 * the root layout, so playback survives switching tabs.
 *
 * It also keeps the listening record honest, with core's rules: a play counts after ~30 s of real audio, and leaving
 * a song early by your own choice (next, previous, picking another) is a skip. Songs that end or fail are neither.
 */
interface PlayerState {
  queue: PlayerTrack[];
  /** The catalog entries behind the queue (same order), for hearts, history and the song sheet. */
  tracks: CatalogTrack[];
  index: number;
  paused: boolean;
  buffering: boolean;
  position: number;
  duration: number;
  error: string | null;
  /** Bumped on every explicit seek so the engine can apply it once. */
  seekTo: { at: number; n: number } | null;
  /** Real listening time of the current song, and whether it already counted as a play. */
  listenedMs: number;
  counted: boolean;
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

const fresh = { position: 0, duration: 0, error: null, listenedMs: 0, counted: false };

export const usePlayer = create<PlayerState>((set, get) => {
  /** Leaving the current song by choice: record a skip if it was really started but not counted. */
  const leave = () => {
    const { tracks, index, listenedMs, counted } = get();
    const t = tracks[index];
    if (t && !counted && recommend.isSkip({ listenedMs, durationS: t.durationS }))
      useTaste.getState().logFeedback(t, 'skip');
  };
  const advance = () => {
    const { index, queue } = get();
    if (index + 1 < queue.length) set({ index: index + 1, ...fresh });
    else set({ paused: true }); // end of the queue
  };

  return {
    queue: [],
    tracks: [],
    index: 0,
    paused: true,
    buffering: false,
    seekTo: null,
    ...fresh,

    playFrom(list, startId, localPathOf) {
      const { queue, startIndex } = buildQueue(
        list,
        startId,
        localPathOf,
        (u) => rankHttps(u),
        useSound.getState().evenVolume,
      );
      if (queue.length === 0) return false;
      leave();
      const byId = new Map(list.map((t) => [t.infohash, t]));
      const tracks = queue.flatMap((q) => byId.get(q.id) ?? []);
      set({ queue, tracks, index: startIndex, paused: false, ...fresh });
      return true;
    },
    toggle() {
      if (get().queue.length > 0) set({ paused: !get().paused });
    },
    next() {
      leave();
      advance();
    },
    previous() {
      const { index, position } = get();
      // Like every player: after a few seconds, "previous" restarts the song.
      if (position > 3 || index === 0) get().seek(0);
      else {
        leave();
        set({ index: index - 1, ...fresh });
      }
    },
    seek(seconds) {
      set({
        seekTo: { at: Math.max(0, seconds), n: (get().seekTo?.n ?? 0) + 1 },
        position: seconds,
      });
    },

    onProgress(position) {
      const s = get();
      // Count only real playback: small forward steps while playing (a seek is a jump, not listening).
      const step = position - s.position;
      const listenedMs =
        !s.paused && step > 0 && step < 2 ? s.listenedMs + step * 1000 : s.listenedMs;
      const t = s.tracks[s.index];
      if (!s.counted && t && listenedMs >= MIN_COUNTED_PLAY_MS) {
        useTaste.getState().logPlay(t);
        set({ position, listenedMs, counted: true });
      } else set({ position, listenedMs });
    },
    onLoad: (duration) => set({ duration, buffering: false }),
    onBuffer: (buffering) => set({ buffering }),
    onEnd: advance,
    onError(message) {
      // A hosted source failed (that host is down): continue the same song from the next mirror, where it was.
      const { queue, index, position } = get();
      const cur = queue[index];
      if (cur) noteSourceFailed(cur.url); // remembered, so the next song tries a better host first
      const [next, ...rest] = cur?.alternates ?? [];
      if (cur && next) {
        const swapped = { ...cur, url: next, alternates: rest };
        set({
          queue: queue.map((q, i) => (i === index ? swapped : q)),
          error: null,
          ...(position > 0 ? { seekTo: { at: position, n: (get().seekTo?.n ?? 0) + 1 } } : {}),
        });
        return;
      }
      // Skip a song that cannot play instead of stopping the whole queue.
      set({ error: message });
      advance();
    },
  };
});

export const currentTrack = (s: Pick<PlayerState, 'queue' | 'index'>): PlayerTrack | undefined =>
  s.queue[s.index];
export const currentCatalogTrack = (
  s: Pick<PlayerState, 'tracks' | 'index'>,
): CatalogTrack | undefined => s.tracks[s.index];
