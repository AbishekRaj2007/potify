'use client';
import { cleanStats, memoryStatsStore, trimStats, type SourceStatsStore } from '@swarmplay/core';
import { idbGet, idbPut } from './idb';

export { cleanStats }; // the tests and older imports read it from here

/**
 * This device's record of how each web host behaved (core `source-score.ts`), kept across reloads in the existing
 * `settings` IndexedDB store. It lists host origins only (no songs, no times of day beyond the last failure), never
 * leaves the device, and is cleared with the rest of the app's data.
 *
 * Reads are synchronous from memory (the transport ranks sources on every play); writes are batched and saved a
 * moment later, so a burst of probes costs one IndexedDB write. Saved data is cleaned on load (core `cleanStats`).
 */
const KEY = 'sourceStats';
const SAVE_DELAY_MS = 2000;

/** Load the saved record (empty if there is none or storage is unavailable) and return a store that saves itself. */
export async function loadSourceStats(): Promise<SourceStatsStore> {
  const saved = cleanStats(await idbGet<unknown>('settings', KEY).catch(() => undefined));
  const mem = memoryStatsStore(saved);
  let timer: ReturnType<typeof setTimeout> | null = null;
  const save = () => {
    timer = null;
    void idbPut('settings', KEY, trimStats(mem.snapshot())).catch(() => undefined); // best effort
  };
  return {
    snapshot: () => mem.snapshot(),
    update(key, fn) {
      mem.update(key, fn);
      timer ??= setTimeout(save, SAVE_DELAY_MS);
    },
  };
}
