import type { SourceStats, SourceStatsMap } from './source-score';

/**
 * Reading a saved host-health record back (web IndexedDB, phone key-value storage). Stored data is still untrusted
 * input (another tab, an older version, a corrupted store), so only valid rows are kept, and the record is kept
 * small: past MAX_STATS_HOSTS hosts, the least-used ones are forgotten.
 */
export const MAX_STATS_HOSTS = 200;

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

export function cleanStats(raw: unknown): SourceStatsMap {
  if (typeof raw !== 'object' || raw === null) return {};
  const out: Record<string, SourceStats> = {};
  for (const [key, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^https?:\/\/[^/\s]+$/.test(key) || typeof v !== 'object' || v === null) continue;
    const s = v as Record<string, unknown>;
    if (!num(s.successes) || !num(s.failures) || !num(s.consecutiveFailures)) continue;
    out[key] = {
      successes: s.successes,
      failures: s.failures,
      consecutiveFailures: s.consecutiveFailures,
      ewmaMs: num(s.ewmaMs) ? s.ewmaMs : null,
      lastFailureAt: num(s.lastFailureAt) ? s.lastFailureAt : null,
    };
  }
  return trimStats(out);
}

export function trimStats(map: SourceStatsMap): SourceStatsMap {
  const entries = Object.entries(map);
  if (entries.length <= MAX_STATS_HOSTS) return map;
  entries.sort(([, a], [, b]) => b.successes + b.failures - (a.successes + a.failures));
  return Object.fromEntries(entries.slice(0, MAX_STATS_HOSTS));
}
