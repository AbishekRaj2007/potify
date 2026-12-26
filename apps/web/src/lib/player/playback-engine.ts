'use client';
import {
  FetchAbortedError,
  queue as q,
  loudnessFactor,
  tick,
  SwarmplayError,
  type CatalogTrack,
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
import { DeckSet, unload } from './deck-set';
import { NowPlaying } from './now-playing';
import type { OutputLevel } from './output-level';
import { noteSkip, reportPlay } from './play-report';
import { prefetchGuess } from './predictive-prefetch';
import { Transitions, type TransitionHost } from './transitions';
import { SleepController } from './sleep-controller';
import type { SourceSwitcher } from './source-switch';
import { currentTrack, nextTrack, patchPlayer, usePlayer } from './store';

/**
 * PlaybackEngine: loads songs and follows the <audio> elements; the public commands sit on top (player-service.ts).
 * It never touches WebTorrent or OPFS directly: it asks TrackFetcher (cache -> peers -> web seed)
 * for a playable `src` and reacts to the element's events. The elements live in the root layout, so
 * playback survives page navigation (CLAUDE.md).
 *
 * There are two elements (deck-set.ts). The active one is the player; the other loads the next song early
 * (gapless) or plays the last one out (crossfade): see transitions.ts. `this.audio` is the active element
 * and `this.now` everything the current song holds (now-playing.ts).
 */
export abstract class PlaybackEngine implements TransitionHost {
  // The public commands (player-service.ts) that the engine's own wiring calls.
  abstract resume(): void;
  abstract pause(): void;
  abstract next(auto?: boolean): void;
  abstract prev(): void;
  abstract seek(seconds: number): void;
  abstract seekBy(deltaS: number): void;

  readonly decks: DeckSet;
  protected now: NowPlaying | null = null;
  private playing = false;
  protected readonly sleep: SleepController;
  protected readonly transitions = new Transitions(this);
  /** Removes every listener and subscription this instance added (see dispose). */
  private readonly lifetime = new AbortController();

  constructor(...elements: [HTMLAudioElement, ...HTMLAudioElement[]]) {
    this.decks = new DeckSet(elements);
    this.sleep = new SleepController(
      () => this.audio.paused,
      (f) => this.level.setFade(f),
      () => this.pause(),
    );
    const on = <K extends keyof HTMLMediaElementEventMap>(ev: K, fn: () => void) =>
      this.decks.onActive(ev, fn, this.lifetime.signal);
    on('playing', () => this.onPlaying());
    on('pause', () => this.onPause());
    on('ended', () => this.onEnded());
    on('waiting', () => this.onWaiting());
    on('timeupdate', () => this.onTimeUpdate());
    on('durationchange', () => this.syncDuration());
    // The element's volume is a product (OutputLevel); only `muted` is read back from it.
    on('volumechange', () => patchPlayer({ muted: this.audio.muted }));
    on('error', () => this.onElementError());
    for (const d of this.decks.all) d.level.setUser(usePlayer.getState().volume);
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
    this.transitions.stop();
    this.now?.release();
    this.now = null;
    this.lifetime.abort();
  }

  protected get audio(): HTMLAudioElement {
    return this.decks.active.el;
  }
  protected get level(): OutputLevel {
    return this.decks.active.level;
  }
  private get sources(): SourceSwitcher {
    return this.decks.active.sources;
  }

  /** The listener took over (pause, skip, seek, another song): a crossfade in progress ends at once. */
  protected interrupt(): void {
    this.transitions.interrupt();
  }

  // ---- TransitionHost ----

  detachNow(): NowPlaying | null {
    const np = this.now;
    this.now = null;
    return np;
  }
  advance(): void {
    patchPlayer({ queue: q.next(usePlayer.getState().queue, true) });
    void this.loadCurrent();
  }

  /**
   * The person is leaving the current song by their own choice (next, previous, another song, the queue). If they had
   * really started it but left before it counted as a play, that is a skip: a small "not this one" for the recommender.
   * Songs that ended by themselves never come through here.
   */
  protected noteLeaving(): void {
    if (this.now) this.now.counter = noteSkip(this.now.track, this.now.counter);
  }

  // ---- loading ----

  protected stop(): void {
    this.transitions.stop();
    this.now?.release();
    this.now = null;
    unload(this.audio);
    patchPlayer({ status: 'idle', currentTime: 0, error: null, transport: null });
    updateMediaMetadata(null);
    setMediaPlaybackState('none');
  }

  refreshProtection(): void {
    const s = usePlayer.getState();
    const cur = currentTrack(s);
    const nxt = nextTrack(s);
    void getServices().then((svc) =>
      svc.cache.setProtected(
        [cur?.infohash, nxt?.infohash, this.transitions.tailHash].filter((x): x is string =>
          Boolean(x),
        ),
      ),
    );
  }

  /** How far to turn this song down (core `loudnessFactor`), or 1 when evening out is off or it is unmeasured. */
  private trackLevel(track: CatalogTrack | null): number {
    if (!track || !useSettings.getState().settings.normalizeVolume) return 1;
    return loudnessFactor(track.loudnessLufs);
  }

  /** Play the queue's current song: the prerolled copy if it is ready (no gap), otherwise fetch it now. */
  protected async loadCurrent(): Promise<void> {
    const track = currentTrack(usePlayer.getState());
    if (!track) return;
    this.now?.release();
    const ready = this.transitions.preroll.take(track.id);
    this.transitions.preroll.cancel(); // a preroll for any other song is no longer wanted
    if (ready && ready.deck !== this.decks.active) {
      unload(this.audio);
      this.decks.activate(ready.deck);
    }
    const np = ready?.now ?? new NowPlaying(track);
    this.now = np;
    this.transitions.newSong();
    patchPlayer({
      status: 'loading',
      error: null,
      currentTime: 0,
      duration: track.durationS,
      transport: null,
    });
    updateMediaMetadata(track);
    this.level.setTrack(this.trackLevel(track));
    try {
      if (ready) return await this.begin(np);
      this.audio.pause();
      this.sources.reset();
      if (isLocalId(track.id)) return await this.loadLocal(np);
      const svc = await getServices();
      if (this.now !== np) return;
      this.refreshProtection();
      const handle = await svc.fetcher.fetch(track, { signal: np.fetchAbort.signal });
      if (this.now !== np) return handle.cancel();
      np.handle = handle;
      this.audio.src = handle.src;
      await this.begin(np);
    } catch (e) {
      if (this.now !== np || e instanceof FetchAbortedError) return;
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
  private async loadLocal(np: NowPlaying): Promise<void> {
    const file = await resolveLocalFile(np.track.id);
    if (this.now !== np) return;
    if (!file) {
      patchPlayer({
        status: 'error',
        error:
          'Could not open that file. Allow access to your music folder again (My music page), or add the folder again.',
      });
      return;
    }
    np.localUrl = URL.createObjectURL(file);
    this.audio.src = np.localUrl;
    await this.begin(np);
  }

  /** The active element has the song's source: press play, watch the download, warm up what comes next. */
  private async begin(np: NowPlaying): Promise<void> {
    patchPlayer({ transport: np.handle?.transport ?? 'cache' });
    this.refreshProtection();
    await this.audio.play().catch((e: unknown) => {
      // Autoplay policy: the user must press play. Not an error.
      if (e instanceof DOMException && e.name === 'NotAllowedError')
        patchPlayer({ status: 'paused' });
      else if (!(e instanceof DOMException && e.name === 'AbortError')) throw e;
    });
    np.handle?.done.catch((e: unknown) => {
      if (this.now === np && e instanceof SwarmplayError && e.code === 'integrity')
        patchPlayer({ error: 'This file failed a safety check and was not saved.' });
    });
    if (np.handle) void this.prefetchNext(np);
  }

  /** Warm up the queue's next song, then (one at a time) the song this person usually plays next. */
  private async prefetchNext(np: NowPlaying): Promise<void> {
    const nxt = nextTrack(usePlayer.getState());
    const signal = np.prefetchAbort.signal;
    if (this.now !== np) return;
    if (nxt && !isLocalId(nxt.id)) {
      // local files have no swarm to warm up
      try {
        const svc = await getServices();
        await svc.fetcher.prefetch(nxt, signal);
      } catch {
        // prefetch is best effort
      }
    }
    if (this.now !== np || signal.aborted) return;
    await prefetchGuess(np.track, nxt, signal);
  }

  // ---- audio element events ----

  private onPlaying(): void {
    this.playing = true;
    const np = this.now;
    if (np && np.firstAudioMs === null) {
      np.firstAudioMs = Math.round(performance.now() - np.requestedAt);
      np.handle?.markFirstAudio();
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
    if (this.now && this.now.firstAudioMs !== null && this.playing) this.now.rebuffers++;
  }
  private syncDuration(): void {
    const d = this.audio.duration;
    if (Number.isFinite(d) && d > 0) patchPlayer({ duration: d });
  }
  private onElementError(): void {
    if (!this.audio.src || usePlayer.getState().status === 'idle') return;
    const switched = this.sources.trySwitch(
      currentTrack(usePlayer.getState()),
      this.now?.handle?.transport,
      () => patchPlayer({ status: 'paused' }),
    );
    if (switched) return patchPlayer({ status: 'loading', error: null });
    patchPlayer({ status: 'error', error: 'This track could not be decoded on this device.' });
  }

  private onTimeUpdate(): void {
    const a = this.audio;
    patchPlayer({ currentTime: a.currentTime });
    updatePositionState(a.duration, a.currentTime, a.playbackRate);
    const np = this.now;
    if (np) {
      const r = tick(np.counter, {
        currentTimeS: a.currentTime,
        playing: !a.paused && !a.seeking,
        seeking: a.seeking,
      });
      np.counter = r.state;
      // ~30 s of real audio happened: count the play (eviction frequency + the local stats log).
      if (r.justCounted && np.handle)
        void reportPlay(np.track, np.handle, { ttfaMs: np.firstAudioMs, rebuffers: np.rebuffers });
    }
    this.sleep.check();
    this.transitions.tick();
  }
}
