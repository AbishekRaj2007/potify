import { MIN_COUNTED_PLAY_MS } from './types';

/**
 * Counts a play only after ~30 s of REAL audio output. We use media time (currentTime) deltas:
 * paused audio, buffering and seeks don't advance it as continuous playback, so skipping around
 * or leaving a tab paused can't inflate popularity.
 */
export interface PlayCounterState {
  trackKey: string | null;
  accumulatedMs: number;
  lastTimeS: number | null;
  counted: boolean;
}

export const initialPlayCounter = (): PlayCounterState => ({
  trackKey: null,
  accumulatedMs: 0,
  lastTimeS: null,
  counted: false,
});

export const startTrack = (trackKey: string): PlayCounterState => ({
  ...initialPlayCounter(),
  trackKey,
});

/** Largest forward step still treated as continuous playback (timeupdate fires ~4x/s). */
const MAX_CONTINUOUS_STEP_S = 1.5;

export interface TickResult {
  state: PlayCounterState;
  /** True exactly once per track: the moment the play becomes countable. */
  justCounted: boolean;
}

export function tick(
  s: PlayCounterState,
  input: { currentTimeS: number; playing: boolean; seeking: boolean },
  thresholdMs: number = MIN_COUNTED_PLAY_MS,
): TickResult {
  if (s.trackKey === null || s.counted)
    return { state: { ...s, lastTimeS: input.currentTimeS }, justCounted: false };
  const last = s.lastTimeS;
  let acc = s.accumulatedMs;
  if (input.playing && !input.seeking && last !== null) {
    const delta = input.currentTimeS - last;
    if (delta > 0 && delta <= MAX_CONTINUOUS_STEP_S) acc += delta * 1000;
  }
  const justCounted = acc >= thresholdMs;
  return {
    state: { ...s, accumulatedMs: acc, lastTimeS: input.currentTimeS, counted: justCounted },
    justCounted,
  };
}
