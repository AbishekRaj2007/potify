import {
  BlockedTrackError,
  FetchAbortedError,
  FetchTimeoutError,
  IntegrityError,
  SwarmplayError,
} from '../result';
import { webSeedUrls } from '../manifest';
import { addBytesByPath, type BytesByPath } from '../peer-locality';
import {
  addBytesByHost,
  emptyBytesBySource,
  type BytesByHost,
  type CatalogTrack,
  type Pool,
} from '../types';

// The types live in ./types.ts; re-exported so existing imports of this module keep working.
export type * from './types';
import type {
  FetchHandle,
  FetchOptions,
  FetchReport,
  TrackFetcherDeps,
  TrackSession,
} from './types';

/**
 * Fetch order for any track: cache, then peers, then web seed.
 *
 * WebTorrent mixes peers and the web seed *inside* one session, so from our side that is two
 * transports: the swarm (peers + web seed) and, as a last resort when the swarm can't start,
 * plain HTTP from the web seed URL (which is also the Phase 1 transport).
 *
 * Everything browser-specific (OPFS, WebTorrent, fetch) is injected, so this runs in Node tests,
 * the seeder and the simulator unchanged.
 */
function withTimeout<T>(p: Promise<T>, ms: number, what: string, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new FetchTimeoutError(what, ms)), ms);
    const onAbort = () => reject(new FetchAbortedError());
    if (signal.aborted) onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(resolve, reject).finally(() => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    });
  });
}

export class TrackFetcher {
  private readonly now: () => number;
  constructor(private readonly deps: TrackFetcherDeps) {
    this.now = deps.now ?? Date.now;
  }

  /**
   * Start fetching a track. Resolves as soon as something is playable (`handle.src`);
   * `handle.done` settles later after the full file is verified and cached.
   */
  async fetch(track: CatalogTrack, options: FetchOptions = {}): Promise<FetchHandle> {
    const outer = options.signal;
    let started = this.now();
    // Moderation: never fetch a banned hash, whatever the (possibly stale) catalog row says.
    if (track.status === 'blocked' || this.deps.isBlocked(track.sha256))
      throw new BlockedTrackError(track.sha256);
    if (outer?.aborted) throw new FetchAbortedError();

    const ctrl = new AbortController();
    outer?.addEventListener('abort', () => ctrl.abort(), { once: true });
    let firstAudioAt: number | null = null;
    const markFirstAudio = () => {
      firstAudioAt ??= this.now();
    };
    const markRequested = () => {
      if (firstAudioAt === null) started = this.now();
    };

    // 1. Local cache
    const cached = await this.deps.cache.open(track.infohash);
    if (cached) {
      const report: FetchReport = {
        trackId: track.id,
        infohash: track.infohash,
        sourceMix: { ...emptyBytesBySource(), cache: cached.sizeBytes },
        ttfaMs: null,
        verified: true,
        cached: 'already',
        integrityRetries: 0,
        transport: 'cache',
      };
      const done = Promise.resolve(report).then((r) => {
        const out = { ...r, ttfaMs: Math.max(0, (firstAudioAt ?? this.now()) - started) };
        this.deps.onReport?.(out);
        return out;
      });
      return {
        src: cached.src,
        transport: 'cache',
        markFirstAudio,
        markRequested,
        done,
        cancel: () => {
          ctrl.abort();
          cached.dispose();
        },
      };
    }

    // 2. Peers (+ web seed mixed in by the swarm), 3. web seed over plain HTTP
    const readyTimeout = this.deps.swarmReadyTimeoutMs ?? 6000;
    let session: TrackSession | null = null;
    let transport: 'rtc' | 'swarm' | 'http' = 'swarm';
    const hasWebSource = webSeedUrls(track).length > 0;
    if (this.deps.rtc && (!hasWebSource || this.deps.preferRtc?.())) {
      let opened: TrackSession | null = null;
      try {
        opened = await this.deps.rtc.open(track, { signal: ctrl.signal });
        await withTimeout(opened.ready, readyTimeout, 'Peer connection', ctrl.signal);
        session = opened;
        transport = 'rtc';
      } catch (e) {
        opened?.destroy();
        if (e instanceof FetchAbortedError || ctrl.signal.aborted) throw new FetchAbortedError();
        // No peer answered: carry on with the swarm, then the web seed.
      }
    }
    if (!session && this.deps.swarm) {
      let opened: TrackSession | null = null;
      try {
        opened = await this.deps.swarm.open(track, { signal: ctrl.signal });
        await withTimeout(opened.ready, readyTimeout, 'Peer connection', ctrl.signal);
        session = opened;
      } catch (e) {
        opened?.destroy(); // don't leave a half-started swarm session (and its peers) running
        if (e instanceof FetchAbortedError || ctrl.signal.aborted) throw new FetchAbortedError();
        // Swarm failed to start: fall through to HTTP (never swallow: it is reported via transport in the report).
      }
    }
    if (!session) {
      if (!this.deps.http || !hasWebSource) {
        throw new SwarmplayError(
          'unavailable',
          'This track is not available right now. You can request it.',
        );
      }
      transport = 'http';
      session = await this.deps.http.open(track, { signal: ctrl.signal });
      await withTimeout(session.ready, readyTimeout * 2, 'Download', ctrl.signal);
    }
    const readyAt = this.now();
    const active = session;

    const done = this.finish(
      track,
      active,
      transport,
      ctrl.signal,
      () => firstAudioAt ?? readyAt,
      () => started,
      options.pool,
    );
    // Avoid an unhandled rejection if the caller never awaits `done`; they still see it when they do.
    done.catch(() => undefined);
    return {
      src: active.src,
      transport,
      markFirstAudio,
      markRequested,
      done,
      cancel: () => ctrl.abort(),
    };
  }

  /** Warm up the next queued track. No-op if it is already cached. */
  async prefetch(track: CatalogTrack, signal: AbortSignal): Promise<void> {
    if (this.deps.isBlocked(track.sha256)) return;
    const hit = await this.deps.cache.open(track.infohash);
    if (hit) {
      hit.dispose();
      return;
    }
    await this.deps.swarm?.prefetch?.(track, { signal });
  }

  private async finish(
    track: CatalogTrack,
    first: TrackSession,
    firstTransport: 'rtc' | 'swarm' | 'http',
    signal: AbortSignal,
    ttfaAt: () => number,
    started: () => number,
    pool?: Pool,
  ): Promise<FetchReport> {
    let session = first;
    let transport = firstTransport;
    let retries = 0;
    const mix = emptyBytesBySource();
    const webSources: BytesByHost = {};
    const peerPaths: BytesByPath = {};
    const absorb = (s: TrackSession) => {
      const b = s.bytes();
      mix.peers += b.peers;
      mix.webseed += b.webseed;
      mix.cache += b.cache;
      addBytesByHost(webSources, s.webBytes?.());
      addBytesByPath(peerPaths, s.peerPathBytes?.());
    };
    const timeoutMs = this.deps.completeTimeoutMs ?? 5 * 60_000;
    const badSources = new Set<string>();
    const maxRetries = Math.max(1, webSeedUrls(track).length);

    try {
      for (;;) {
        const data = await withTimeout(session.completed, timeoutMs, 'Download', signal);
        absorb(session);
        const actual = await this.deps.sha256(data);
        if (actual === track.sha256) {
          const cached = await this.deps.cache.store(track, data, { pool });
          const report: FetchReport = {
            trackId: track.id,
            infohash: track.infohash,
            sourceMix: mix,
            webSources,
            ...(Object.keys(peerPaths).length ? { peerPaths } : {}),
            ttfaMs: Math.max(0, ttfaAt() - started()),
            verified: true,
            cached,
            integrityRetries: retries,
            transport,
          };
          this.deps.onReport?.(report);
          return report;
        }
        // Integrity failure: the swarm (or a web source) handed us bytes whose SHA-256 doesn't match the catalog.
        // Retry over HTTP, skipping every web source that already served bad bytes. With one source that is
        // ONE retry, as before; with mirrors, each source gets one chance. Nothing unverified is ever cached.
        const badOrigin = session.origin?.();
        if (badOrigin) badSources.add(badOrigin);
        session.destroy();
        const left = webSeedUrls(track).filter((u) => !badSources.has(u));
        if (retries >= maxRetries || !this.deps.http || left.length === 0)
          throw new IntegrityError(track.sha256, actual);
        retries += 1;
        transport = 'http';
        session = await this.deps.http.open(track, { signal, exclude: badSources });
      }
    } finally {
      session.destroy();
    }
  }
}
