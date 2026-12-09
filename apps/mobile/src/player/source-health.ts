import {
  cleanStats,
  memoryStatsStore,
  rankSources,
  recordFailure,
  recordSuccess,
  sourceKey,
  trimStats,
  type SourceStatsStore,
} from '@swarmplay/core';

/**
 * This phone's record of how each web host behaved, with the same core rules as the web app (source-score.ts):
 * ranked by measured speed and failures, with a cooldown for hosts that just failed. It holds host origins only,
 * never leaves the phone, and is saved in the app's key-value storage (src/storage/kv.ts).
 *
 * What is measured: streaming start time (the player asked for a URL until it loaded) is a success with that time;
 * a source that fails to stream or download, or serves the wrong bytes, is a failure. A completed download is NOT
 * recorded as a success with its duration: a whole-file time is not comparable to a start time and would make every
 * host that served a download look slow.
 */
export interface KvLike {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

const KEY = 'sourceStats';
const SAVE_DELAY_MS = 2000;

let store: SourceStatsStore = memoryStatsStore();
let save: () => void = () => {};
const started = new Map<string, number>();

/** Load the saved record (empty if none or unreadable); later changes are saved a moment after they happen. */
export async function loadSourceHealth(kv: KvLike): Promise<void> {
  let saved = {};
  try {
    const raw = await kv.getItem(KEY);
    saved = cleanStats(raw ? JSON.parse(raw) : null);
  } catch {
    // unreadable: start fresh
  }
  store = memoryStatsStore(saved);
  let timer: ReturnType<typeof setTimeout> | null = null;
  save = () => {
    timer ??= setTimeout(() => {
      timer = null;
      kv.setItem(KEY, JSON.stringify(trimStats(store.snapshot()))).catch(() => undefined); // best effort
    }, SAVE_DELAY_MS);
  };
}

export const sourceHealth = (): SourceStatsStore => store;

/** A song's sources, best first for this phone (publisher order until something is known). */
export const rankHttps = (urls: readonly string[], now = Date.now()): string[] =>
  rankSources(urls, store.snapshot(), now);

const hostOf = (url: string) => (url.startsWith('https://') ? sourceKey(url) : null);

/** The player started loading `url`. Only web sources are measured; saved files are ignored. */
export function noteSourceStart(url: string, now = Date.now()): void {
  if (hostOf(url)) started.set(url, now);
}

/** `url` loaded and can play: a success, timed from noteSourceStart. */
export function noteSourceLoaded(url: string, now = Date.now()): void {
  const key = hostOf(url);
  const t0 = started.get(url);
  started.delete(url);
  if (!key || t0 === undefined) return;
  store.update(key, (p) => recordSuccess(p, now - t0));
  save();
}

/** `url` failed (would not stream, download failed, or wrong bytes). */
export function noteSourceFailed(url: string, now = Date.now()): void {
  const key = hostOf(url);
  started.delete(url);
  if (!key) return;
  store.update(key, (p) => recordFailure(p, now));
  save();
}
