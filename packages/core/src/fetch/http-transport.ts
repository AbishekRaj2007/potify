import { FetchAbortedError, SwarmplayError } from '../result';
import { emptyBytesBySource, type BytesBySource, type CatalogTrack } from '../types';
import type { TrackSession, Transport } from './track-fetcher';

/**
 * Plain HTTP from the web seed: the Phase 1 transport and the last-resort fallback.
 *
 * The <audio> element streams `webSeedUrl` directly (the browser does Range requests natively,
 * so playback starts after the first bytes). In parallel we download the whole file once so it can
 * be SHA-256 verified and cached; the browser's HTTP cache usually makes that second read free.
 */
export function createHttpTransport(fetchImpl: typeof fetch = fetch): Transport {
  return {
    async open(track: CatalogTrack, { signal }): Promise<TrackSession> {
      const url = track.webSeedUrl;
      if (!url) throw new SwarmplayError('no-web-seed', 'This track has no HTTP source yet.');
      let received = 0;
      const internal = new AbortController();
      const abort = () => internal.abort();
      signal.addEventListener('abort', abort, { once: true });

      const completed = (async () => {
        const res = await fetchImpl(url, { signal: internal.signal });
        if (!res.ok || !res.body)
          throw new SwarmplayError('http', `Download failed (${res.status}).`);
        const chunks: Uint8Array[] = [];
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          received += value.length;
        }
        const out = new Uint8Array(received);
        let o = 0;
        for (const c of chunks) {
          out.set(c, o);
          o += c.length;
        }
        return out;
      })();
      completed.catch(() => undefined);

      // "Ready" as soon as the origin answers a HEAD: the element can start range-requesting.
      const ready = fetchImpl(url, { method: 'HEAD', signal: internal.signal }).then((r) => {
        if (!r.ok) throw new SwarmplayError('http', `Source unavailable (${r.status}).`);
      });
      ready.catch(() => undefined);

      return {
        src: url,
        ready,
        completed,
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
