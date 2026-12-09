/**
 * Source health for the publisher: does every link of every song answer, with the right size, and how fast? It
 * runs on the publisher's machine only (listeners' apps keep their own per-device record, core source-score.ts).
 * A song with fewer than two working links is flagged: one outage away from being unplayable for new listeners.
 */
import { webSeedUrls } from '@swarmplay/core';
import type { SeedTrack } from '../seed-file';

export interface SourceResult {
  url: string;
  role: 'primary' | 'mirror';
  /** Answered 2xx with the expected size (or no size given). */
  ok: boolean;
  status?: number;
  /** Size the host reported, when it did. */
  sizeBytes?: number;
  ms: number;
  problem?: string;
}

export type SongRisk = 'unplayable' | 'single-source' | 'ok';

export interface SongSources {
  title: string;
  artist: string;
  sha256: string | null;
  sources: SourceResult[];
  working: number;
  risk: SongRisk;
}

/** Pure: how exposed a song is, from how many of its links work. */
export const riskOf = (working: number): SongRisk =>
  working === 0 ? 'unplayable' : working === 1 ? 'single-source' : 'ok';

export async function checkOneSource(
  url: string,
  expectedSize: number | null,
  fetchFn: typeof fetch,
  timeoutMs: number,
  now: () => number = Date.now,
): Promise<Omit<SourceResult, 'role'>> {
  const t0 = now();
  try {
    const r = await fetchFn(url, { method: 'HEAD', signal: AbortSignal.timeout(timeoutMs) });
    const ms = now() - t0;
    const len = Number(r.headers.get('content-length'));
    const sizeBytes = len > 0 ? len : undefined;
    if (!r.ok) return { url, ok: false, status: r.status, ms, problem: `HTTP ${r.status}` };
    if (expectedSize && sizeBytes !== undefined && sizeBytes !== expectedSize)
      return {
        url,
        ok: false,
        status: r.status,
        sizeBytes,
        ms,
        problem: `size ${sizeBytes} B, catalog says ${expectedSize} B`,
      };
    return { url, ok: true, status: r.status, ...(sizeBytes ? { sizeBytes } : {}), ms };
  } catch (e) {
    const timedOut = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
    return { url, ok: false, ms: now() - t0, problem: timedOut ? 'timed out' : 'not reachable' };
  }
}

/** Run `fn` over `items` with at most `limit` in flight, keeping the input order in the result. */
async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (t: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

export async function checkSources(
  tracks: readonly SeedTrack[],
  fetchFn: typeof fetch = fetch,
  opts: { timeoutMs?: number; concurrency?: number } = {},
): Promise<SongSources[]> {
  const timeoutMs = opts.timeoutMs ?? 8000;
  const jobs = tracks.flatMap((t, ti) =>
    webSeedUrls(t).map(
      (url, si) =>
        ({ ti, url, role: si === 0 && url === t.webSeedUrl ? 'primary' : 'mirror' }) as const,
    ),
  );
  const results = await mapLimit(jobs, opts.concurrency ?? 4, async (j) => ({
    ti: j.ti,
    result: {
      ...(await checkOneSource(j.url, tracks[j.ti]?.sizeBytes ?? null, fetchFn, timeoutMs)),
      role: j.role,
    } satisfies SourceResult,
  }));
  return tracks
    .map((t, ti) => {
      const sources = results.filter((r) => r.ti === ti).map((r) => r.result);
      const working = sources.filter((s) => s.ok).length;
      return {
        title: t.title,
        artist: t.artist,
        sha256: t.sha256,
        sources,
        working,
        risk: riskOf(working),
      };
    })
    .sort((a, b) => a.working - b.working); // most exposed first
}
