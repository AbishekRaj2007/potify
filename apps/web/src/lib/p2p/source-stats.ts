'use client';
import {
  memoryStatsStore,
  type SourceStats,
  type SourceStatsMap,
  type SourceStatsStore,
} from '@swarmplay/core';
import { idbGet, idbPut } from './idb';

/**
 * This device's record of how each web host behaved (core `source-score.ts`), kept across reloads in the existing
 * `settings` IndexedDB store. It lists host origins only (no songs, no times of day beyond the last failure), never
 * leaves the device, and is cleared with the rest of the app's data.
 *
 * Reads are synchronous from memory (the transport ranks sources on every play); writes are batched and saved a
 * moment later, so a burst of probes costs one IndexedDB write.
 */
const KEY = 'sourceStats';
/** Keep the record small: past this many hosts, the least-used ones are forgotten. */
const MAX_HOSTS = 200;
const SAVE_DELAY_MS = 2000;

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** Stored data is still untrusted input (another tab, an older version, a corrupted store): keep only valid rows. */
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
  return trim(out);
}

function trim(map: SourceStatsMap): SourceStatsMap {
  const entries = Object.entries(map);
  if (entries.length <= MAX_HOSTS) return map;
  entries.sort(([, a], [, b]) => b.successes + b.failures - (a.successes + a.failures));
  return Object.fromEntries(entries.slice(0, MAX_HOSTS));
}

/** Load the saved record (empty if there is none or storage is unavailable) and return a store that saves itself. */
export async function loadSourceStats(): Promise<SourceStatsStore> {
  const saved = cleanStats(await idbGet<unknown>('settings', KEY).catch(() => undefined));
  const mem = memoryStatsStore(saved);
  let timer: ReturnType<typeof setTimeout> | null = null;
  const save = () => {
    timer = null;
    void idbPut('settings', KEY, trim(mem.snapshot())).catch(() => undefined); // best effort
  };
  return {
    snapshot: () => mem.snapshot(),
    update(key, fn) {
      mem.update(key, fn);
      timer ??= setTimeout(save, SAVE_DELAY_MS);
    },
  };
}
