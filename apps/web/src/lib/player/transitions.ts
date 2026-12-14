'use client';
import {
  isDataSaving,
  queue as q,
  shouldPreroll,
  shouldStartCrossfade,
  stopsAtTrackEnd,
} from '@swarmplay/core';
import { useSettings } from '../p2p/settings-store';
import { CrossfadeController } from './crossfade-controller';
import type { DeckSet } from './deck-set';
import type { NowPlaying } from './now-playing';
import { readNetwork } from './predictive-prefetch';
import { Preroller } from './preroll';
import { usePlayer } from './store';

/** What the transitions need from the player. */
export interface TransitionHost {
  readonly decks: DeckSet;
  /** Let go of the current song WITHOUT releasing it (it keeps playing out) and return it. */
  detachNow(): NowPlaying | null;
  /** Move the queue on as if the song ended by itself, and load the next song. */
  advance(): void;
  /** Re-apply cache eviction protection (current, next and fading-out song). */
  refreshProtection(): void;
}

/**
 * How one song turns into the next, checked on every `timeupdate` of the active element:
 * - preroll (gapless, core `gapless.ts`): load the next song on the idle deck shortly before the end;
 * - crossfade (core `crossfade.ts`): in the last seconds, start the next song under the current one.
 * A crossfade uses the prerolled song when it is ready, so the incoming song starts at once.
 */
export class Transitions {
  readonly preroll = new Preroller();
  private readonly fader = new CrossfadeController();
  /** The next song preroll was started for during this song (so a failure is not retried on every tick). */
  private prerollFor: string | null = null;
  private tail: string | null = null;

  constructor(private readonly host: TransitionHost) {}

  /** The song fading out during a crossfade, kept protected from eviction while it still plays. */
  get tailHash(): string | null {
    return this.tail;
  }

  /** The listener took over (pause, skip, seek, another song): a crossfade in progress ends at once. */
  interrupt(): void {
    if (this.fader.running) this.fader.stop();
  }

  /** A new song became current: it gets its own preroll decision. */
  newSong(): void {
    this.prerollFor = null;
  }

  stop(): void {
    this.fader.stop();
    this.preroll.cancel();
  }

  tick(): void {
    this.maybePreroll();
    this.maybeCrossfade();
  }

  /** What decides both preroll and crossfade, read from the active element, the queue and the settings. */
  private endState() {
    const s = usePlayer.getState();
    const a = this.host.decks.active.el;
    return {
      settings: useSettings.getState().settings,
      durationS: a.duration,
      currentTimeS: a.currentTime,
      paused: a.paused,
      currentId: q.currentId(s.queue),
      nextId: q.peekNext(s.queue),
      sleepStopsAtEnd: stopsAtTrackEnd(s.sleep),
      dataSaving: isDataSaving(readNetwork()),
    };
  }

  private maybePreroll(): void {
    const idle = this.host.decks.idle;
    if (!idle || this.fader.running) return;
    const e = this.endState();
    if (!e.nextId || this.prerollFor === e.nextId) return;
    const go = shouldPreroll({
      ...e,
      gapless: e.settings.gapless,
      crossfadeS: e.settings.crossfadeS,
    });
    const track = usePlayer.getState().tracks[e.nextId];
    if (!go || !track) return;
    this.prerollFor = e.nextId;
    void this.preroll.start(track, idle);
  }

  /**
   * Hand the playing song to the fader (it keeps playing on its deck and fades out) and start the next song on the
   * other deck, which fades in. For the listener the song ended by itself: no skip is recorded, and repeat-one, the
   * end of the queue and a sleep stop are left to end normally (`shouldStartCrossfade`).
   */
  private maybeCrossfade(): void {
    const decks = this.host.decks;
    const incoming = decks.idle;
    if (this.fader.running || !incoming) return;
    const e = this.endState();
    if (!shouldStartCrossfade({ ...e, crossfadeS: e.settings.crossfadeS })) return;
    const out = decks.active;
    // What the outgoing song holds stays alive until it is silent, then the fader releases it.
    const old = this.host.detachNow();
    old?.prefetchAbort.abort();
    this.tail = old?.track.infohash ?? null;
    decks.activate(incoming);
    const release = () => {
      old?.release();
      this.tail = null;
      this.host.refreshProtection();
    };
    const fadeS = Math.min(e.settings.crossfadeS, e.durationS - e.currentTimeS);
    this.fader.start({ el: out.el, level: out.level, release }, incoming, fadeS);
    this.host.advance();
  }
}
