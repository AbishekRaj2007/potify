/**
 * Sleep timer: pure decisions about when to fade and stop playback. The player calls `checkSleep`
 * often (on every `timeupdate` and once a second) and acts on the answer; nothing here touches audio.
 *
 * Design notes:
 * - "After N minutes" stores an absolute wall-clock end time, not a countdown. A countdown kept by
 *   setInterval drifts and stalls when a background tab is throttled; comparing against `Date.now()`
 *   is correct whenever it is checked, however late.
 * - The clock keeps running while paused, like a phone's sleep timer: it means "stop by 23:30",
 *   not "play 30 more minutes of audio".
 * - "End of this song" is a separate kind because it is not a time: the player checks it when a
 *   song ends by itself (`stopsAtTrackEnd`).
 */

export type SleepTimer =
  { kind: 'off' } | { kind: 'after'; minutes: number; endsAt: number } | { kind: 'end-of-track' };

/** Choices offered in the menu. */
export const SLEEP_PRESETS_MIN = [15, 30, 45, 60] as const;
/** The volume fades out over this long before the stop, so sleep is not interrupted by a cut. */
export const SLEEP_FADE_MS = 10_000;
/** Upper bound for a timer; anything longer is almost certainly a bad input. */
export const MAX_SLEEP_MINUTES = 12 * 60;

export const sleepOff = (): SleepTimer => ({ kind: 'off' });
export const sleepAtEndOfTrack = (): SleepTimer => ({ kind: 'end-of-track' });

/** A timer that stops playback `minutes` from `now`. Throws RangeError for a non-positive, non-finite or huge value. */
export function sleepAfter(minutes: number, now: number): Extract<SleepTimer, { kind: 'after' }> {
  if (!Number.isFinite(minutes) || minutes <= 0 || minutes > MAX_SLEEP_MINUTES)
    throw new RangeError(`Sleep timer must be between 0 and ${MAX_SLEEP_MINUTES} minutes`);
  return { kind: 'after', minutes, endsAt: now + minutes * 60_000 };
}

/** Milliseconds left on a timed timer (never negative), or null when the timer is not time-based. */
export function remainingMs(t: SleepTimer, now: number): number | null {
  return t.kind === 'after' ? Math.max(0, t.endsAt - now) : null;
}

export type SleepDecision =
  | { action: 'none' }
  /** Multiply the listener's volume by `volumeFactor` (0..1). */
  | { action: 'fade'; volumeFactor: number }
  | { action: 'stop' };

/**
 * What the player should do right now. Within the last `fadeMs` the volume factor falls from 1 to 0
 * on a squared curve: loudness is perceived roughly logarithmically, so a linear fade sounds like it
 * does nothing for most of its length and then drops off; squaring spreads the change out.
 */
export function checkSleep(t: SleepTimer, now: number, fadeMs = SLEEP_FADE_MS): SleepDecision {
  if (t.kind !== 'after') return { action: 'none' };
  const left = t.endsAt - now;
  if (left <= 0) return { action: 'stop' };
  if (fadeMs > 0 && left < fadeMs) {
    const x = left / fadeMs;
    return { action: 'fade', volumeFactor: x * x };
  }
  return { action: 'none' };
}

/** True when the player should stop instead of advancing after a song ends by itself. */
export const stopsAtTrackEnd = (t: SleepTimer): boolean => t.kind === 'end-of-track';

/** "4:05" or "1:02:30" for the countdown label (rounded up, so it never shows 0:00 while still running). */
export function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}
