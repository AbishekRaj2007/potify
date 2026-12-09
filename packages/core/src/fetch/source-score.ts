/**
 * Which web source to try first: a small, per-device health record of every host that served (or failed to serve)
 * a song, and a pure ranking over it.
 *
 * Why per host and not per URL: mirrors of different songs on the same host share its uplink and its outages, so
 * one bad experience with a host is evidence about all of its files.
 *
 * Why an EWMA of latency: it weights recent measurements more (a host that got faster is believed quickly) while
 * one slow request does not erase a long good history. alpha = 0.3 means about the last 3-6 samples dominate.
 *
 * Why a cooldown instead of dropping a failing host: hosts come back. A host that just failed is tried last for a
 * while (longer after each consecutive failure, capped), but never removed, so a song whose only source had a
 * blip still plays. Unknown hosts keep the publisher's order (primary first), so a fresh device behaves exactly as
 * before any stats exist.
 */

export interface SourceStats {
  /** Probes or downloads that answered. */
  successes: number;
  /** Probes or downloads that failed or timed out. */
  failures: number;
  /** Failures since the last success (drives the cooldown length). */
  consecutiveFailures: number;
  /** Smoothed time-to-answer in ms, or null before the first success. */
  ewmaMs: number | null;
  /** When the last failure happened (ms since epoch), or null. */
  lastFailureAt: number | null;
}

export type SourceStatsMap = Readonly<Record<string, SourceStats>>;

export const EWMA_ALPHA = 0.3;
/** Assumed latency for a host we have never heard from: middling, so a fast known host beats it. */
export const UNKNOWN_LATENCY_MS = 800;
/** Base cooldown after a failure; doubles with each consecutive failure up to MAX_COOLDOWN_MS. */
export const BASE_COOLDOWN_MS = 30_000;
export const MAX_COOLDOWN_MS = 10 * 60_000;
/** Each unit of failure rate costs this much "virtual latency", so flaky hosts rank below steady ones. */
export const FAILURE_PENALTY_MS = 3000;
/** Added on top of everything while a host is cooling down, so it always ranks below hosts that are not. */
const COOLDOWN_PENALTY_MS = 1_000_000;

export const emptyStats = (): SourceStats => ({
  successes: 0,
  failures: 0,
  consecutiveFailures: 0,
  ewmaMs: null,
  lastFailureAt: null,
});

/** The key a URL's health is stored under: its origin (scheme + host + port). Null for anything unparsable. */
export function sourceKey(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

export function recordSuccess(s: SourceStats | undefined, latencyMs: number): SourceStats {
  const prev = s ?? emptyStats();
  const ms = Math.max(0, Number.isFinite(latencyMs) ? latencyMs : 0);
  return {
    ...prev,
    successes: prev.successes + 1,
    consecutiveFailures: 0,
    ewmaMs: prev.ewmaMs === null ? ms : EWMA_ALPHA * ms + (1 - EWMA_ALPHA) * prev.ewmaMs,
  };
}

export function recordFailure(s: SourceStats | undefined, now: number): SourceStats {
  const prev = s ?? emptyStats();
  return {
    ...prev,
    failures: prev.failures + 1,
    consecutiveFailures: prev.consecutiveFailures + 1,
    lastFailureAt: now,
  };
}

export function cooldownMs(s: SourceStats): number {
  if (s.consecutiveFailures === 0) return 0;
  return Math.min(MAX_COOLDOWN_MS, BASE_COOLDOWN_MS * 2 ** (s.consecutiveFailures - 1));
}

export function inCooldown(s: SourceStats | undefined, now: number): boolean {
  if (!s || s.lastFailureAt === null) return false;
  return now - s.lastFailureAt < cooldownMs(s);
}

/** Tunable weights (the simulator sweeps them; apps use the defaults). */
export interface ScoreOptions {
  failurePenaltyMs?: number;
  unknownLatencyMs?: number;
}

/** Expected cost of trying this source, in "virtual ms". Lower is better. */
export function scoreSource(
  s: SourceStats | undefined,
  now: number,
  opts: ScoreOptions = {},
): number {
  const unknown = opts.unknownLatencyMs ?? UNKNOWN_LATENCY_MS;
  if (!s) return unknown;
  const total = s.successes + s.failures;
  const failureRate = total > 0 ? s.failures / total : 0;
  const latency = s.ewmaMs ?? unknown;
  const penalty = opts.failurePenaltyMs ?? FAILURE_PENALTY_MS;
  return latency + failureRate * penalty + (inCooldown(s, now) ? COOLDOWN_PENALTY_MS : 0);
}

/**
 * Order a song's sources best first. Stable: equal scores (e.g. no stats at all) keep the publisher's order, so
 * the primary stays first until this device has learned something.
 */
export function rankSources(
  urls: readonly string[],
  stats: SourceStatsMap,
  now: number,
  opts: ScoreOptions = {},
): string[] {
  return urls
    .map((url, i) => {
      const key = sourceKey(url);
      return { url, i, score: scoreSource(key ? stats[key] : undefined, now, opts) };
    })
    .sort((a, b) => a.score - b.score || a.i - b.i)
    .map((x) => x.url);
}

/** Where a transport reads and writes host health. The web app persists it; tests and the seeder keep it in memory. */
export interface SourceStatsStore {
  snapshot(): SourceStatsMap;
  update(key: string, fn: (prev: SourceStats | undefined) => SourceStats): void;
}

export function memoryStatsStore(initial: SourceStatsMap = {}): SourceStatsStore {
  let map: Record<string, SourceStats> = { ...initial };
  return {
    snapshot: () => map,
    update(key, fn) {
      map = { ...map, [key]: fn(map[key]) };
    },
  };
}
