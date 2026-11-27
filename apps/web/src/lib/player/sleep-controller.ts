'use client';
import { checkSleep, sleepOff, stopsAtTrackEnd, type SleepTimer } from '@swarmplay/core';
import { useNotices } from '../presence/network-store';
import { patchPlayer, usePlayer } from './store';

/**
 * Applies the sleep timer (decisions in core `sleep-timer.ts`) to the <audio> element: fades the
 * volume over the last seconds, then pauses. Kept apart from PlayerService so playback code stays
 * readable; the service only forwards a few events here.
 */
export class SleepController {
  /**
   * While fading, the listener's own volume. The element's volume is then lowered without touching
   * the store, so the slider does not visibly sink, and it is restored once the timer ends. Null when
   * no fade is in progress.
   */
  private baseVolume: number | null = null;
  private interval: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly audio: HTMLAudioElement,
    private readonly pause: () => void,
  ) {}

  /** True while a fade is lowering the element's volume (so `volumechange` is not the listener). */
  get fading(): boolean {
    return this.baseVolume !== null;
  }

  /** Arm, change or cancel the timer. */
  set(t: SleepTimer): void {
    this.endFade();
    patchPlayer({ sleep: t });
    if (this.interval) clearInterval(this.interval);
    this.interval = null;
    // `timeupdate` already calls check() ~4x/s while playing; the interval covers paused time.
    if (t.kind === 'after') this.interval = setInterval(() => this.check(), 1000);
  }

  /** The listener moved the volume. Returns true if it was absorbed by a fade in progress. */
  setVolumeDuringFade(vol: number): boolean {
    if (this.baseVolume === null) return false;
    this.baseVolume = vol; // the next fade step scales from the new level
    patchPlayer({ volume: vol });
    return true;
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
      if (this.audio.paused) return; // nothing audible to fade
      if (this.baseVolume === null) this.baseVolume = this.audio.volume;
      this.audio.volume = this.baseVolume * d.volumeFactor;
      return;
    }
    // Time is up. If the listener already paused, clear the timer quietly.
    const wasPlaying = !this.audio.paused;
    if (wasPlaying) this.pause();
    this.set(sleepOff()); // also restores the volume
    if (wasPlaying) useNotices.getState().push('info', 'Sleep timer: playback paused.');
  }

  private endFade(): void {
    if (this.baseVolume === null) return;
    const base = this.baseVolume;
    this.baseVolume = null;
    this.audio.volume = base;
  }
}
