'use client';
import { checkSleep, sleepOff, stopsAtTrackEnd, type SleepTimer } from '@swarmplay/core';
import { useNotices } from '../presence/network-store';
import { patchPlayer, usePlayer } from './store';

/**
 * Applies the sleep timer (decisions in core `sleep-timer.ts`): fades the output over the last seconds, then pauses.
 * The fade goes through the player's OutputLevel, so the listener's volume (and the slider) never moves and nothing
 * has to be restored afterwards. Kept apart from PlayerService so playback code stays readable.
 */
export class SleepController {
  private interval: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly isPaused: () => boolean,
    private readonly setFade: (factor: number) => void,
    private readonly pause: () => void,
  ) {}

  /** Arm, change or cancel the timer. */
  set(t: SleepTimer): void {
    this.setFade(1);
    patchPlayer({ sleep: t });
    if (this.interval) clearInterval(this.interval);
    this.interval = null;
    // `timeupdate` already calls check() ~4x/s while playing; the interval covers paused time.
    if (t.kind === 'after') this.interval = setInterval(() => this.check(), 1000);
  }

  /** A song ended by itself. Returns true if the timer says to stop instead of advancing. */
  onTrackEnded(): boolean {
    if (!stopsAtTrackEnd(usePlayer.getState().sleep)) return false;
    this.set(sleepOff());
    useNotices.getState().push('info', 'Sleep timer: stopped at the end of the song.');
    return true;
  }

  check(): void {
    const d = checkSleep(usePlayer.getState().sleep, Date.now());
    if (d.action === 'none') return;
    if (d.action === 'fade') {
      if (!this.isPaused()) this.setFade(d.volumeFactor); // nothing audible to fade while paused
      return;
    }
    // Time is up. If the listener already paused, clear the timer quietly.
    const wasPlaying = !this.isPaused();
    if (wasPlaying) this.pause();
    this.set(sleepOff()); // also ends the fade
    if (wasPlaying) useNotices.getState().push('info', 'Sleep timer: playback paused.');
  }
}
