'use client';
import {
  FetchAbortedError,
  nextWebSource,
  queue as q,
  recommend,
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
import { setPresenceInputs } from '../presence/inputs';
import {
  bindMediaSession,
  setMediaPlaybackState,
  updateMediaMetadata,
  updatePositionState,
} from './media-session';
import { logFeedback } from '../taste/feedback';
import { logPlay } from './play-log';
import { SleepController } from './sleep-controller';
import { currentTrack, nextTrack, patchPlayer, usePlayer } from './store';

/**
 * PlayerService: the transport-independent playback API (play, pause, next, seek, queue) over one
 * <audio> element. It never touches WebTorrent or OPFS directly: it asks TrackFetcher (cache -> peers
 * -> web seed) for a playable `src` and reacts to the element's events. The element lives in the root
 * layout, so playback survives page navigation (CLAUDE.md).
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
  /** Web sources the element already failed on for the current track (mirror fallover; see onElementError). */
  private triedSources = new Set<string>();
  private readonly sleep: SleepController;

  constructor(private readonly audio: HTMLAudioElement) {
    this.sleep = new SleepController(audio, () => this.pause());
    audio.preload = 'auto';
    const on = <K extends keyof HTMLMediaElementEventMap>(ev: K, fn: () => void) =>
      audio.addEventListener(ev, fn);
    on('playing', () => this.onPlaying());
    on('pause', () => this.onPause());
    on('ended', () => this.onEnded());
    on('waiting', () => this.onWaiting());
    on('timeupdate', () => this.onTimeUpdate());
    on('durationchange', () => this.syncDuration());
    on('volumechange', () =>
      patchPlayer(
        !this.sleep.fading ? { volume: audio.volume, muted: audio.muted } : { muted: audio.muted }, // a sleep fade is not the listener changing the volume
      ),
    );
    on('error', () => this.onElementError());
    audio.volume = usePlayer.getState().volume;
    bindMediaSession({
      play: () => this.resume(),
      pause: () => this.pause(),
      next: () => this.next(),
      prev: () => this.prev(),
      seekTo: (s) => this.seek(s),
      seekBy: (d) => this.seek(audio.currentTime + d),
    });
  }

  // ---- public API (used by UI + keyboard shortcuts + media session) ----

  /** Start playing `track`. `context` is the list it came from (becomes the queue). */
  async play(track: CatalogTrack, context?: CatalogTrack[]): Promise<void> {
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
    this.audio.pause();
  }
  next(auto = false): void {
    if (!auto) this.noteLeaving();
    const s = usePlayer.getState();
    const queue = q.next(s.queue, auto);
    patchPlayer({ queue });
    if (q.currentId(queue)) void this.loadCurrent();
    else this.stop();
  }
  prev(): void {
    if (this.audio.currentTime > 3) return this.seek(0);
    this.noteLeaving();
    patchPlayer({ queue: q.prev(usePlayer.getState().queue) });
    void this.loadCurrent();
  }
  seek(seconds: number): void {
    const d = this.audio.duration;
    const max = Number.isFinite(d) ? d : usePlayer.getState().duration;
    this.audio.currentTime = Math.max(0, Math.min(seconds, max || seconds));
  }
  setVolume(v: number): void {
    const vol = Math.max(0, Math.min(1, v));
    if (!this.sleep.setVolumeDuringFade(vol)) this.audio.volume = vol;
    if (this.audio.muted && v > 0) this.audio.muted = false;
  }
  /** Arm, change or cancel the sleep timer (see core `sleep-timer.ts`). */
  setSleepTimer(t: SleepTimer): void {
    this.sleep.set(t);
  }
  toggleMute(): void {
    this.audio.muted = !this.audio.muted;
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
    patchPlayer({ queue: q.removeAt(s.queue, orderPos) });
    if (removingCurrent) {
      if (q.currentId(usePlayer.getState().queue)) void this.loadCurrent();
      else this.stop();
    } else this.refreshProtection();
  }
  jumpTo(orderPos: number): void {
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
    const track = currentTrack(usePlayer.getState());
    const c = this.counter;
    if (!track || c.trackKey !== track.id || c.counted) return;
    if (!recommend.isSkip({ listenedMs: c.accumulatedMs, durationS: track.durationS })) return;
    void logFeedback({
      kind: 'skip',
      at: Date.now(),
      infohash: track.infohash,
      artist: track.artist,
      album: track.album,
    });
    this.counter = { ...c, trackKey: null }; // noted once, even if several actions follow
  }

  // ---- loading ----

  private cancelCurrent(): void {
    this.abort?.abort();
    this.prefetchAbort?.abort();
    this.handle?.cancel();
    this.handle = null;
  }

  private stop(): void {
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
      svc.cache.setProtected([cur?.infohash, nxt?.infohash].filter((x): x is string => Boolean(x))),
    );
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
    this.triedSources = new Set();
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

  private async prefetchNext(my: number): Promise<void> {
    const nxt = nextTrack(usePlayer.getState());
    if (!nxt || my !== this.token || isLocalId(nxt.id)) return; // local files have no swarm to warm up
    this.prefetchAbort = new AbortController();
    try {
      const svc = await getServices();
      await svc.fetcher.prefetch(nxt, this.prefetchAbort.signal);
    } catch {
      // prefetch is best effort
    }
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
    if (this.switchSource()) return;
    patchPlayer({ status: 'error', error: 'This track could not be decoded on this device.' });
  }

  /**
   * The element failed while streaming one web source (e.g. that host went down mid-song): carry on from the
   * same position on the next source of the song (primary, then mirrors). Returns false if there is none.
   * Only HTTP sessions stream a web address; cache blobs and the swarm stream are not switched.
   */
  private switchSource(): boolean {
    const track = currentTrack(usePlayer.getState());
    if (!track || this.handle?.transport !== 'http') return false;
    const failed = this.audio.currentSrc || this.audio.src;
    this.triedSources.add(failed);
    const next = nextWebSource(track, failed, this.triedSources);
    if (!next) return false;
    const at = this.audio.currentTime;
    const resume = () => {
      if (at > 0) this.audio.currentTime = at;
      void this.audio.play().catch(() => patchPlayer({ status: 'paused' }));
    };
    this.audio.addEventListener('loadedmetadata', resume, { once: true });
    this.audio.src = next;
    patchPlayer({ status: 'loading', error: null });
    return true;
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
    if (r.justCounted) void this.reportPlay();
    this.sleep.check();
  }

  /** ~30 s of real audio happened: count the play (eviction frequency + the local stats log). */
  private async reportPlay(): Promise<void> {
    const track = currentTrack(usePlayer.getState());
    const handle = this.handle;
    if (!track || !handle) return;
    const report = await Promise.race([
      handle.done.catch(() => null),
      new Promise<null>((r) => setTimeout(() => r(null), 20_000)),
    ]);
    await logPlay({
      at: Date.now(),
      infohash: track.infohash,
      title: track.title,
      artist: track.artist,
      album: track.album,
      sourceMix: report?.sourceMix ?? { cache: 0, peers: 0, webseed: 0 },
      ...(report?.webSources ? { webSources: report.webSources } : {}),
      ttfaMs: this.firstAudioMs,
      rebuffers: this.rebuffers,
    });
    const svc = await getServices();
    await svc.cache.recordPlay(track.infohash);
  }
}

// Module singleton, set by <PlayerProvider/> once the <audio> element exists.
let instance: PlayerService | null = null;
export const setPlayer = (p: PlayerService | null) => {
  instance = p;
};
export const getPlayer = (): PlayerService | null => instance;
