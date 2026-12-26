'use client';
import { queue as q, type CatalogTrack, type SleepTimer } from '@swarmplay/core';
import { PlaybackEngine } from './playback-engine';
import { currentTrack, patchPlayer, usePlayer } from './store';

/**
 * PlayerService: the public playback API (play, pause, next, seek, volume, queue) used by the UI, keyboard shortcuts
 * and the media session. Loading and the <audio> elements are the engine's job (playback-engine.ts); the commands
 * here edit the queue and tell the engine what to play.
 */
export class PlayerService extends PlaybackEngine {
  /** Start playing `track`. `context` is the list it came from (becomes the queue). */
  async play(track: CatalogTrack, context?: CatalogTrack[]): Promise<void> {
    this.interrupt();
    if (currentTrack(usePlayer.getState())?.id !== track.id) this.noteLeaving();
    const list = context?.length ? context : [track];
    const tracks = { ...usePlayer.getState().tracks };
    for (const t of list) tracks[t.id] = t;
    const idx = Math.max(
      0,
      list.findIndex((t) => t.id === track.id),
    );
    const queue = q.setQueue(
      usePlayer.getState().queue,
      list.map((t) => t.id),
      idx,
    );
    patchPlayer({ tracks, queue });
    await this.loadCurrent();
  }

  toggle(): void {
    if (this.audio.paused) this.resume();
    else this.pause();
  }
  resume(): void {
    if (!currentTrack(usePlayer.getState())) return;
    if (!this.audio.src) void this.loadCurrent();
    else void this.audio.play().catch(() => patchPlayer({ status: 'paused' }));
  }
  pause(): void {
    this.interrupt();
    this.audio.pause();
  }
  next(auto = false): void {
    if (!auto) {
      this.interrupt();
      this.noteLeaving();
    }
    const s = usePlayer.getState();
    const queue = q.next(s.queue, auto);
    patchPlayer({ queue });
    if (q.currentId(queue)) void this.loadCurrent();
    else this.stop();
  }
  prev(): void {
    this.interrupt();
    if (this.audio.currentTime > 3) return this.seek(0);
    this.noteLeaving();
    patchPlayer({ queue: q.prev(usePlayer.getState().queue) });
    void this.loadCurrent();
  }
  seekBy(deltaS: number): void {
    this.seek(this.audio.currentTime + deltaS);
  }
  seek(seconds: number): void {
    this.interrupt();
    const d = this.audio.duration;
    const max = Number.isFinite(d) ? d : usePlayer.getState().duration;
    this.audio.currentTime = Math.max(0, Math.min(seconds, max || seconds));
  }
  setVolume(v: number): void {
    const vol = Math.max(0, Math.min(1, v));
    for (const d of this.decks.all) d.level.setUser(vol);
    patchPlayer({ volume: vol });
    if (this.audio.muted && v > 0) for (const d of this.decks.all) d.el.muted = false;
  }
  /** Arm, change or cancel the sleep timer (see core `sleep-timer.ts`). */
  setSleepTimer(t: SleepTimer): void {
    this.sleep.set(t);
  }
  toggleMute(): void {
    const muted = !this.audio.muted;
    for (const d of this.decks.all) d.el.muted = muted;
  }
  toggleShuffle(): void {
    const s = usePlayer.getState();
    patchPlayer({ queue: q.setShuffle(s.queue, !s.queue.shuffle) });
    this.refreshProtection();
  }
  cycleRepeat(): void {
    const s = usePlayer.getState();
    patchPlayer({ queue: { ...s.queue, repeat: q.cycleRepeat(s.queue.repeat) } });
  }
  enqueue(track: CatalogTrack, next = false): void {
    const s = usePlayer.getState();
    const queue =
      s.queue.ids.length === 0
        ? q.setQueue(s.queue, [track.id], 0)
        : next
          ? q.playNext(s.queue, track.id)
          : q.enqueue(s.queue, track.id);
    patchPlayer({ tracks: { ...s.tracks, [track.id]: track }, queue });
    if (s.queue.ids.length === 0) void this.loadCurrent();
    else this.refreshProtection();
  }
  removeFromQueue(orderPos: number): void {
    const s = usePlayer.getState();
    const removingCurrent = orderPos === s.queue.pos;
    if (removingCurrent) this.interrupt();
    patchPlayer({ queue: q.removeAt(s.queue, orderPos) });
    if (removingCurrent) {
      if (q.currentId(usePlayer.getState().queue)) void this.loadCurrent();
      else this.stop();
    } else this.refreshProtection();
  }
  jumpTo(orderPos: number): void {
    this.interrupt();
    this.noteLeaving();
    patchPlayer({ queue: { ...usePlayer.getState().queue, pos: orderPos } });
    void this.loadCurrent();
  }
}

// Module singleton, set by <PlayerProvider/> once the <audio> element exists.
let instance: PlayerService | null = null;
export const setPlayer = (p: PlayerService | null) => {
  instance = p;
};
export const getPlayer = (): PlayerService | null => instance;
