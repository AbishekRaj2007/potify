'use client';
import {
  FetchAbortedError,
  queue as q,
  shouldStartCrossfade,
  stopsAtTrackEnd,
  loudnessFactor,
  startTrack,
  tick,
  SwarmplayError,
  type CatalogTrack,
  type FetchHandle,
  type PlayCounterState,
  type SleepTimer,
} from '@swarmplay/core';
import { isLocalId, resolveLocalFile } from '../music/local-library';
import { getServices } from '../p2p/services';
import { useSettings } from '../p2p/settings-store';
import { setPresenceInputs } from '../presence/inputs';
import {
  bindMediaSession,
  setMediaPlaybackState,
  updateMediaMetadata,
  updatePositionState,
} from './media-session';
import { CrossfadeController, type Deck } from './crossfade-controller';
import { OutputLevel } from './output-level';
import { noteSkip, reportPlay } from './play-report';
import { prefetchGuess } from './predictive-prefetch';
import { SleepController } from './sleep-controller';
import { SourceSwitcher } from './source-switch';
import { currentTrack, nextTrack, patchPlayer, usePlayer } from './store';

/**
 * PlayerService: the transport-independent playback API (play, pause, next, seek, queue) over <audio>
 * elements. It never touches WebTorrent or OPFS directly: it asks TrackFetcher (cache -> peers -> web seed)
 * for a playable `src` and reacts to the element's events. The elements live in the root layout, so
 * playback survives page navigation (CLAUDE.md).
 *
 * There are two elements ("decks") so a crossfade can start the next song under the current one. Only the
 * ACTIVE deck drives the player: events from the other one (a song fading out) are ignored, and every
 * `this.audio` below means the active element.
 */
export class PlayerService {
  private token = 0;
  private handle: FetchHandle | null = null;
  private abort: AbortController | null = null;
  private prefetchAbort: AbortController | null = null;
  private counter: PlayCounterState = startTrack('');
  private rebuffers = 0;
  private loadStartedAt = 0;
  private firstAudioMs: number | null = null;
  private playing = false;
  /** Blob URL of the local file being played, revoked when the next track loads. */
  private localUrl: string | null = null;
  private readonly sleep: SleepController;
  /** Each deck: its element, its volume mixer (listener volume x song loudness x fade, see output-level.ts) and its
   * mirror fallover when the element fails mid-stream (see onElementError). */
  private readonly decks: Array<Deck & { sources: SourceSwitcher }>;
  private active = 0;
  private readonly fader = new CrossfadeController();
  /** The song fading out during a crossfade, kept protected from eviction while it still plays. */
  private tailHash: string | null = null;
  /** Removes every listener and subscription this instance added (see dispose). */
  private readonly lifetime = new AbortController();

  constructor(...elements: [HTMLAudioElement, ...HTMLAudioElement[]]) {
    this.decks = elements.slice(0, 2).map((el) => ({
      el,
      level: new OutputLevel(el),
      sources: new SourceSwitcher(el),
    }));
    this.sleep = new SleepController(
      () => this.audio.paused,
      (f) => this.level.setFade(f),
      () => this.pause(),
    );
    for (const { el } of this.decks) {
      el.preload = 'auto';
      // Only the active deck speaks for the player; a deck fading out is the fader's business.
      const on = <K extends keyof HTMLMediaElementEventMap>(ev: K, fn: () => void) =>
        el.addEventListener(
          ev,
          () => {
            if (el === this.audio) fn();
          },
          { signal: this.lifetime.signal },
        );
      on('playing', () => this.onPlaying());
      on('pause', () => this.onPause());
      on('ended', () => this.onEnded());
      on('waiting', () => this.onWaiting());
      on('timeupdate', () => this.onTimeUpdate());
      on('durationchange', () => this.syncDuration());
      // The element's volume is a product (OutputLevel); only `muted` is read back from it.
      on('volumechange', () => patchPlayer({ muted: el.muted }));
      on('error', () => this.onElementError());
    }
    for (const d of this.decks) d.level.setUser(usePlayer.getState().volume);
    this.markActive();
    // Turning "even out volume" on or off applies to the song already playing.
    const unsubscribe = useSettings.subscribe((s, prev) => {
      if (s.settings.normalizeVolume !== prev.settings.normalizeVolume)
        this.level.setTrack(this.trackLevel(currentTrack(usePlayer.getState())));
    });
    this.lifetime.signal.addEventListener('abort', unsubscribe);
    bindMediaSession({
      play: () => this.resume(),
      pause: () => this.pause(),
      next: () => this.next(),
      prev: () => this.prev(),
      seekTo: (s) => this.seek(s),
      seekBy: (d) => this.seekBy(d),
    });
  }

  /**
   * Detach from the elements. React runs effects twice in development (StrictMode), so without this a second
   * PlayerService would share the elements with a first one that still reacts to their events: two players
   * advancing one queue.
   */
  dispose(): void {
    this.fader.stop();
    this.lifetime.abort();
  }

  /** `data-active` on the element that is the player right now (for tests and devtools: `audio[data-active]`). */
  private markActive(): void {
    this.decks.forEach((d, i) => d.el.toggleAttribute('data-active', i === this.active));
  }

  private get deck(): Deck & { sources: SourceSwitcher } {
    const d = this.decks[this.active] ?? this.decks[0];
    if (!d) throw new Error('PlayerService needs an <audio> element');
    return d;
  }
  private get audio(): HTMLAudioElement {
    return this.deck.el;
  }
  private get level(): OutputLevel {
    return this.deck.level;
  }
  private get sources(): SourceSwitcher {
    return this.deck.sources;
  }

  /** The listener took over (pause, skip, seek, another song): a crossfade in progress ends at once. */
  private interrupt(): void {
    if (this.fader.running) this.fader.stop();
  }

  // ---- public API (used by UI + keyboard shortcuts + media session) ----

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
    for (const d of this.decks) d.level.setUser(vol);
    patchPlayer({ volume: vol });
    if (this.audio.muted && v > 0) for (const d of this.decks) d.el.muted = false;
  }
  /** Arm, change or cancel the sleep timer (see core `sleep-timer.ts`). */
  setSleepTimer(t: SleepTimer): void {
    this.sleep.set(t);
  }
  toggleMute(): void {
    const muted = !this.audio.muted;
    for (const d of this.decks) d.el.muted = muted;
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

  /**
   * The person is leaving the current song by their own choice (next, previous, another song, the queue). If they had
   * really started it but left before it counted as a play, that is a skip: a small "not this one" for the recommender.
   * Songs that ended by themselves never come through here.
   */
  private noteLeaving(): void {
    this.counter = noteSkip(currentTrack(usePlayer.getState()), this.counter);
  }

  // ---- loading ----

  private cancelCurrent(): void {
    this.abort?.abort();
    this.prefetchAbort?.abort();
    this.handle?.cancel();
    this.handle = null;
  }

  private stop(): void {
    this.interrupt();
    this.token++;
    this.cancelCurrent();
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    patchPlayer({ status: 'idle', currentTime: 0, error: null, transport: null });
    updateMediaMetadata(null);
    setMediaPlaybackState('none');
  }

  private refreshProtection(): void {
    const s = usePlayer.getState();
    const cur = currentTrack(s);
    const nxt = nextTrack(s);
    void getServices().then((svc) =>
      svc.cache.setProtected(
        [cur?.infohash, nxt?.infohash, this.tailHash].filter((x): x is string => Boolean(x)),
      ),
    );
  }

  /** How far to turn this song down (core `loudnessFactor`), or 1 when evening out is off or it is unmeasured. */
  private trackLevel(track: CatalogTrack | null): number {
    if (!track || !useSettings.getState().settings.normalizeVolume) return 1;
    return loudnessFactor(track.loudnessLufs);
  }

  private async loadCurrent(): Promise<void> {
    const track = currentTrack(usePlayer.getState());
    if (!track) return;
    const my = ++this.token;
    this.cancelCurrent();
    const abort = new AbortController();
    this.abort = abort;
    this.counter = startTrack(track.id);
    this.rebuffers = 0;
    this.sources.reset();
    this.firstAudioMs = null;
    this.loadStartedAt = performance.now();
    patchPlayer({
      status: 'loading',
      error: null,
      currentTime: 0,
      duration: track.durationS,
      transport: null,
    });
    updateMediaMetadata(track);
    this.audio.pause();
    this.level.setTrack(this.trackLevel(track));
    if (this.localUrl) {
      URL.revokeObjectURL(this.localUrl);
      this.localUrl = null;
    }
    if (isLocalId(track.id)) return this.loadLocal(track, my);
    try {
      const svc = await getServices();
      if (my !== this.token) return;
      this.refreshProtection();
      const handle = await svc.fetcher.fetch(track, { signal: abort.signal });
      if (my !== this.token) return handle.cancel();
      this.handle = handle;
      patchPlayer({ transport: handle.transport });
      this.audio.src = handle.src;
      await this.audio.play().catch((e: unknown) => {
        // Autoplay policy: the user must press play. Not an error.
        if (e instanceof DOMException && e.name === 'NotAllowedError')
          patchPlayer({ status: 'paused' });
        else if (!(e instanceof DOMException && e.name === 'AbortError')) throw e;
      });
      handle.done.catch((e: unknown) => {
        if (my === this.token && e instanceof SwarmplayError && e.code === 'integrity')
          patchPlayer({ error: 'This file failed a safety check and was not saved.' });
      });
      void this.prefetchNext(my);
    } catch (e) {
      if (my !== this.token || e instanceof FetchAbortedError) return;
      patchPlayer({
        status: 'error',
        error:
          e instanceof SwarmplayError
            ? e.message
            : 'Could not play this track. Check your connection and try again.',
      });
    }
  }

  /**
   * A song from the user's own music folder: played straight from the file. No swarm, cache or sharing involved
   * (it is private), and it isn't counted in stats. The file is resolved FIRST, while the click that started
   * playback is still a fresh user gesture, in case the browser must ask for folder access again.
   */
  private async loadLocal(track: CatalogTrack, my: number): Promise<void> {
    const file = await resolveLocalFile(track.id);
    if (my !== this.token) return;
    if (!file) {
      patchPlayer({
        status: 'error',
        error:
          'Could not open that file. Allow access to your music folder again (My music page), or add the folder again.',
      });
      return;
    }
    this.localUrl = URL.createObjectURL(file);
    patchPlayer({ transport: 'cache' });
    this.audio.src = this.localUrl;
    await this.audio.play().catch(() => patchPlayer({ status: 'paused' }));
  }

  /** Warm up the queue's next song, then (one at a time) the song this person usually plays next. */
  private async prefetchNext(my: number): Promise<void> {
    const s = usePlayer.getState();
    const cur = currentTrack(s);
    const nxt = nextTrack(s);
    if (my !== this.token || !cur || isLocalId(cur.id)) return;
    const abort = new AbortController();
    this.prefetchAbort = abort;
    if (nxt && !isLocalId(nxt.id)) {
      // local files have no swarm to warm up
      try {
        const svc = await getServices();
        await svc.fetcher.prefetch(nxt, abort.signal);
      } catch {
        // prefetch is best effort
      }
    }
    if (my !== this.token || abort.signal.aborted) return;
    await prefetchGuess(cur, nxt, abort.signal);
  }

  // ---- audio element events ----

  private onPlaying(): void {
    this.playing = true;
    if (this.firstAudioMs === null) {
      this.firstAudioMs = Math.round(performance.now() - this.loadStartedAt);
      this.handle?.markFirstAudio();
    }
    patchPlayer({ status: 'playing' });
    setPresenceInputs({ audioPlaying: true });
    setMediaPlaybackState('playing');
  }
  private onPause(): void {
    this.playing = false;
    if (this.audio.ended) return;
    if (usePlayer.getState().status !== 'loading' && usePlayer.getState().status !== 'error')
      patchPlayer({ status: 'paused' });
    setPresenceInputs({ audioPlaying: false });
    setMediaPlaybackState('paused');
  }
  private onEnded(): void {
    this.playing = false;
    setPresenceInputs({ audioPlaying: false });
    if (this.sleep.onTrackEnded()) {
      // Sleep timer "end of this song": stay on the finished song instead of advancing.
      // onPause ignores ended media, so set the status here.
      patchPlayer({ status: 'paused' });
      setMediaPlaybackState('paused');
      return;
    }
    this.next(true);
  }
  private onWaiting(): void {
    if (this.firstAudioMs !== null && this.playing) this.rebuffers++;
  }
  private syncDuration(): void {
    const d = this.audio.duration;
    if (Number.isFinite(d) && d > 0) patchPlayer({ duration: d });
  }
  private onElementError(): void {
    if (!this.audio.src || usePlayer.getState().status === 'idle') return;
    const switched = this.sources.trySwitch(
      currentTrack(usePlayer.getState()),
      this.handle?.transport,
      () => patchPlayer({ status: 'paused' }),
    );
    if (switched) return patchPlayer({ status: 'loading', error: null });
    patchPlayer({ status: 'error', error: 'This track could not be decoded on this device.' });
  }

  private onTimeUpdate(): void {
    const a = this.audio;
    patchPlayer({ currentTime: a.currentTime });
    updatePositionState(a.duration, a.currentTime, a.playbackRate);
    const r = tick(this.counter, {
      currentTimeS: a.currentTime,
      playing: !a.paused && !a.seeking,
      seeking: a.seeking,
    });
    this.counter = r.state;
    if (r.justCounted) this.countPlay();
    this.sleep.check();
    this.maybeCrossfade();
  }

  /**
   * Near the end of a song, with crossfade on: hand the playing song to the fader (it keeps playing on its deck and
   * fades out) and load the next song on the other deck, which fades in. For the listener the song ended by itself:
   * no skip is recorded, and repeat-one, the end of the queue and a sleep stop are left to end normally.
   */
  private maybeCrossfade(): void {
    if (this.fader.running || this.decks.length < 2) return;
    const s = usePlayer.getState();
    const a = this.audio;
    const fadeS = useSettings.getState().settings.crossfadeS;
    const go = shouldStartCrossfade({
      crossfadeS: fadeS,
      durationS: a.duration,
      currentTimeS: a.currentTime,
      paused: a.paused,
      currentId: q.currentId(s.queue),
      nextId: q.peekNext(s.queue),
      sleepStopsAtEnd: stopsAtTrackEnd(s.sleep),
    });
    if (!go) return;
    // What the outgoing song holds stays alive until it is silent, then the fader releases it.
    const out = this.deck;
    const { handle, abort, localUrl } = this;
    this.handle = null;
    this.abort = null;
    this.localUrl = null;
    this.tailHash = currentTrack(s)?.infohash ?? null;
    this.active = (this.active + 1) % this.decks.length;
    this.markActive();
    this.fader.start(
      {
        el: out.el,
        level: out.level,
        release: () => {
          abort?.abort();
          handle?.cancel();
          if (localUrl) URL.revokeObjectURL(localUrl);
          this.tailHash = null;
          this.refreshProtection();
        },
      },
      this.deck,
      Math.min(fadeS, a.duration - a.currentTime),
    );
    patchPlayer({ queue: q.next(s.queue, true) });
    void this.loadCurrent();
  }

  /** ~30 s of real audio happened: count the play (eviction frequency + the local stats log). */
  private countPlay(): void {
    const track = currentTrack(usePlayer.getState());
    if (!track || !this.handle) return;
    void reportPlay(track, this.handle, { ttfaMs: this.firstAudioMs, rebuffers: this.rebuffers });
  }
}

// Module singleton, set by <PlayerProvider/> once the <audio> element exists.
let instance: PlayerService | null = null;
export const setPlayer = (p: PlayerService | null) => {
  instance = p;
};
export const getPlayer = (): PlayerService | null => instance;
