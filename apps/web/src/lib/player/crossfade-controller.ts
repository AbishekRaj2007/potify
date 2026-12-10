'use client';
import { crossfadeGains } from '@swarmplay/core';
import type { OutputLevel } from './output-level';

/** One <audio> element and its volume mixer. The player has two, so the next song can start under the current one. */
export interface Deck {
  el: HTMLAudioElement;
  level: OutputLevel;
}

/** The song fading out, plus how to let go of what it holds (its fetch, a blob URL) once it is silent. */
export interface Tail extends Deck {
  release(): void;
}

const STEP_MS = 50;
/** Give up on a fade that has not finished this long after it should have (a stalled song, a frozen tab). */
const GRACE_MS = 20_000;

/**
 * Runs one crossfade: lowers the outgoing deck and raises the incoming one with core's equal-power curve, each by its
 * own playback position (`crossfadeGains`). When the outgoing song is silent or ends it is stopped and released; when
 * the incoming one is at full level the fade is over. `stop()` ends it at once (the listener paused, skipped, seeked).
 */
export class CrossfadeController {
  private tail: Tail | null = null;
  private incoming: Deck | null = null;
  private fadeS = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private deadline = 0;

  get running(): boolean {
    return this.timer !== null;
  }

  start(tail: Tail, incoming: Deck, fadeS: number): void {
    this.stop();
    this.tail = tail;
    this.incoming = incoming;
    this.fadeS = fadeS;
    this.deadline = Date.now() + fadeS * 1000 + GRACE_MS;
    incoming.level.setFade(0);
    this.timer = setInterval(() => this.step(), STEP_MS);
    this.step();
  }

  /** End now: the old song goes silent and is released, the new one plays at full level. */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.dropTail();
    this.incoming?.level.setFade(1);
    this.incoming = null;
  }

  private step(): void {
    const tail = this.tail;
    const inc = this.incoming;
    if (!inc || Date.now() > this.deadline) return this.stop();
    const remaining = tail ? tail.el.duration - tail.el.currentTime : 0;
    const g = crossfadeGains({
      outRemainingS: Number.isFinite(remaining) ? remaining : 0,
      inElapsedS: inc.el.currentTime,
      fadeS: this.fadeS,
    });
    if (tail) {
      tail.level.setFade(g.out);
      if (g.out <= 0 || tail.el.ended || tail.el.paused) this.dropTail();
    }
    inc.level.setFade(g.in);
    if (!this.tail && g.in >= 1) this.stop();
  }

  private dropTail(): void {
    const t = this.tail;
    if (!t) return;
    this.tail = null;
    t.el.pause();
    t.el.removeAttribute('src');
    t.el.load();
    t.level.setFade(1);
    t.release();
  }
}
