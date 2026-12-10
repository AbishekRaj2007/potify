import { confidentPrediction, predictNext, type Confidence, type NextSongModel } from './next-song';

/**
 * When a predicted song may be downloaded early. A guess can be wrong, and a wrong guess spends the listener's data,
 * so the rules are conservative: never on a metered or slow connection, never when the person asked to save data,
 * one song at a time, and only when the model is confident.
 */

/** What the platform says about the connection (the browser's Network Information API, or the phone's). */
export interface NetworkInfo {
  /** The person turned on "data saver". */
  saveData?: boolean;
  /** 'wifi', 'ethernet', 'cellular', 'none', 'unknown', ... */
  type?: string;
  /** '4g', '3g', '2g', 'slow-2g' (a speed estimate, not the radio). */
  effectiveType?: string;
  /** The phone says the connection is metered (Android). */
  metered?: boolean;
}

export type PrefetchVerdict =
  { ok: true } | { ok: false; reason: 'save-data' | 'metered' | 'slow' | 'offline' };

/**
 * May a GUESSED song be downloaded now? (The next song in the queue is not a guess and keeps its own, older rule.)
 * No information means yes: most browsers without the Network Information API are desktop browsers on fixed lines.
 */
export function predictivePrefetchAllowed(net: NetworkInfo | null | undefined): PrefetchVerdict {
  if (!net) return { ok: true };
  if (net.saveData) return { ok: false, reason: 'save-data' };
  if (net.type === 'none') return { ok: false, reason: 'offline' };
  if (net.metered || net.type === 'cellular') return { ok: false, reason: 'metered' };
  if (net.effectiveType === '2g' || net.effectiveType === 'slow-2g' || net.effectiveType === '3g')
    return { ok: false, reason: 'slow' };
  return { ok: true };
}

export interface PrefetchChoiceInput {
  model: NextSongModel;
  /** The song playing now. */
  current: string;
  /** The queue's next song (already prefetched by the queue rule), if any. */
  queueNext?: string | null;
  /** Songs already on the device: nothing to gain. */
  isCached: (infohash: string) => boolean;
  /** Songs that may not be fetched at all (blocklist) or that the catalog no longer lists. */
  isAllowed: (infohash: string) => boolean;
  confidence?: Confidence;
}

/**
 * The one guessed song worth downloading early, or null. Pure: the caller does the I/O.
 *
 * When the queue already names a next song, a guess is downloaded too only if the person, after this song, more often
 * plays the guess than the queue's song (they habitually leave the queue here). Otherwise the queue is trusted and
 * nothing extra is spent.
 */
export function choosePredictedPrefetch(input: PrefetchChoiceInput): string | null {
  const all = predictNext(input.model, input.current, { exclude: [input.current] });
  const queueP = input.queueNext
    ? (all.find((p) => p.infohash === input.queueNext)?.probability ?? 0)
    : 0;
  const usable = all.filter((p) => p.infohash !== input.queueNext && input.isAllowed(p.infohash));
  // Confidence is judged on the best usable guess; an already-cached favourite means there is nothing to do.
  const top = confidentPrediction(usable, input.confidence);
  if (!top || top.probability <= queueP || input.isCached(top.infohash)) return null;
  return top.infohash;
}
