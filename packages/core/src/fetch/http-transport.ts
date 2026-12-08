import { webSeedUrls } from '../manifest';
import { FetchAbortedError, SwarmplayError } from '../result';
import {
  emptyBytesBySource,
  type BytesByHost,
  type BytesBySource,
  type CatalogTrack,
} from '../types';
import { raceSources, type ProbeOutcome } from './source-race';
import {
  rankSources,
  recordFailure,
  recordSuccess,
  sourceKey,
  type SourceStatsStore,
} from './source-score';
import type { TrackSession, Transport } from './track-fetcher';

export interface HttpTransportOptions {
  /** How long one source may take to answer the HEAD probe before it counts as failed. */
  probeTimeoutMs?: number;
  /** Start a backup probe if the best source has not answered after this long (capped at probeTimeoutMs). */
  hedgeMs?: number;
  /** This device's record of each host's speed and failures; sources are tried best first and every probe or
   *  failed download updates it. Without one, sources keep the publisher's order. */
  stats?: SourceStatsStore;
  now?: () => number;
}

/**
 * Plain HTTP from the web seed: the Phase 1 transport and the last-resort fallback.
 *
 * A song may have several sources (primary `webSeedUrl` + `mirrors`, see `webSeedUrls`). They are ranked by this
 * device's health record (`rankSources`) and raced with hedging (`raceSources`): the first one that answers a HEAD
 * becomes the address the <audio> element streams (the browser does Range requests natively, so playback starts
 * after the first bytes). In parallel we download the whole file once so it can be SHA-256 verified and cached;
 * if that download fails, the next source is tried.
 *
 * Why HEAD first and not just GET: the element needs ONE address to stream from, and a cheap probe tells us
 * which source is up without starting a second full download. Mirrors are never trusted: the fetcher checks
 * the bytes against the catalog's sha256 and, on a mismatch, reopens with that source excluded.
 */
export function createHttpTransport(
  fetchImpl: typeof fetch = fetch,
  opts: HttpTransportOptions = {},
): Transport {
  const probeTimeoutMs = opts.probeTimeoutMs ?? 4000;
  const hedgeMs = Math.min(opts.hedgeMs ?? 300, probeTimeoutMs);
  const now = opts.now ?? Date.now;
  const note = (url: string, ok: boolean, ms: number) => {
    const key = sourceKey(url);
    if (!key || !opts.stats) return;
    opts.stats.update(key, (prev) => (ok ? recordSuccess(prev, ms) : recordFailure(prev, now())));
  };
  return {
    async open(track: CatalogTrack, { signal, exclude }): Promise<TrackSession> {
      const allowed = webSeedUrls(track).filter((u) => !exclude?.has(u));
      const urls = opts.stats ? rankSources(allowed, opts.stats.snapshot(), now()) : allowed;
      const first = urls[0];
      if (!first) throw new SwarmplayError('no-web-seed', 'This track has no HTTP source yet.');
      let received = 0;
      const byHost: BytesByHost = {};
      let src = first;
      let origin: string | null = null;
      const internal = new AbortController();
      const abort = () => internal.abort();
      signal.addEventListener('abort', abort, { once: true });

      /** HEAD one source, giving up after `probeTimeoutMs` so a hung mirror cannot stall playback. */
      const probe = async (url: string, raceSignal: AbortSignal): Promise<ProbeOutcome> => {
        const ctrl = new AbortController();
        const onAbort = () => ctrl.abort();
        raceSignal.addEventListener('abort', onAbort, { once: true });
        const timer = setTimeout(() => ctrl.abort(), probeTimeoutMs);
        const t0 = now();
        try {
          const r = await fetchImpl(url, { method: 'HEAD', signal: ctrl.signal });
          return { ok: r.ok, ms: now() - t0 };
        } catch (e) {
          if (raceSignal.aborted) throw e; // lost the race or cancelled: not the source's fault
          return { ok: false, ms: now() - t0 };
        } finally {
          clearTimeout(timer);
          raceSignal.removeEventListener('abort', onAbort);
        }
      };

      // "Ready" as soon as one source answers: the element can start range-requesting it.
      const ready = (async () => {
        const winner = await raceSources(urls, probe, {
          hedgeMs,
          signal: internal.signal,
          onOutcome: (url, o) => note(url, o.ok, o.ms),
        });
        if (winner) {
          src = winner;
          return;
        }
        throw new SwarmplayError(
          'http',
          urls.length > 1
            ? `Source unavailable (none of ${urls.length} sources answered).`
            : `Source unavailable (${first}).`,
        );
      })();
      ready.catch(() => undefined);

      const download = async (url: string): Promise<Uint8Array> => {
        const host = sourceKey(url) ?? url;
        const res = await fetchImpl(url, { signal: internal.signal });
        if (!res.ok || !res.body)
          throw new SwarmplayError('http', `Download failed (${res.status}).`);
        const chunks: Uint8Array[] = [];
        let got = 0;
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          got += value.length;
          received += value.length;
          byHost[host] = (byHost[host] ?? 0) + value.length;
        }
        const out = new Uint8Array(got);
        let o = 0;
        for (const c of chunks) {
          out.set(c, o);
          o += c.length;
        }
        return out;
      };

      // Download from the source that answered first, then the others in order if it breaks mid-way.
      const completed = (async () => {
        await ready;
        const order = [src, ...urls.filter((u) => u !== src)];
        let lastError: unknown = null;
        for (const url of order) {
          if (internal.signal.aborted) throw new FetchAbortedError();
          try {
            const data = await download(url);
            origin = url;
            return data;
          } catch (e) {
            lastError = e;
            if (!internal.signal.aborted) note(url, false, 0);
          }
        }
        throw lastError instanceof Error
          ? lastError
          : new SwarmplayError('http', 'Download failed.');
      })();
      completed.catch(() => undefined);

      return {
        get src() {
          return src;
        },
        ready,
        completed,
        origin: () => origin,
        webBytes: () => ({ ...byHost }),
        bytes(): BytesBySource {
          return { ...emptyBytesBySource(), webseed: received };
        },
        destroy() {
          signal.removeEventListener('abort', abort);
          if (signal.aborted) return;
          internal.abort();
        },
      };
    },
  };
}

export { FetchAbortedError };
