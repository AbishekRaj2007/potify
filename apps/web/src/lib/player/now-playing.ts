'use client';
import {
  startTrack,
  type CatalogTrack,
  type FetchHandle,
  type PlayCounterState,
} from '@swarmplay/core';

/**
 * What one song holds while it plays: its fetch, its blob URL (songs from the listener's own folder), the warm-up of
 * what comes after it, and the numbers for its play report. `release()` lets go of all of it at once, which is what
 * a skip, a stop or the end of a crossfade needs.
 */
export class NowPlaying {
  handle: FetchHandle | null = null;
  localUrl: string | null = null;
  readonly fetchAbort = new AbortController();
  readonly prefetchAbort = new AbortController();
  counter: PlayCounterState;
  rebuffers = 0;
  firstAudioMs: number | null = null;
  /** When the listener asked for this song (reset when a prerolled song is handed over). */
  requestedAt = performance.now();

  constructor(readonly track: CatalogTrack) {
    this.counter = startTrack(track.id);
  }

  /** The listener has now asked for this song (it was loaded ahead of time). */
  markRequested(): void {
    this.requestedAt = performance.now();
    this.handle?.markRequested();
  }

  release(): void {
    this.fetchAbort.abort();
    this.prefetchAbort.abort();
    this.handle?.cancel();
    this.handle = null;
    if (this.localUrl) URL.revokeObjectURL(this.localUrl);
    this.localUrl = null;
  }
}
