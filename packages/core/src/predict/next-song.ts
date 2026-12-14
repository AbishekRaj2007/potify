import { HALF_LIFE_MS, recencyWeight } from '../recommend/decay';

/**
 * A tiny next-song model: "after song A, this person usually plays B". It is a first-order Markov chain over the
 * counted plays this device already keeps (nothing new is recorded and nothing leaves the device). The player uses it
 * to download the most likely next song early, so it starts instantly even when the queue does not say what is next.
 *
 * Why a Markov chain and not the recommender: the recommender answers "what might this person like?", which is a
 * long list. Prefetching needs "what will they most likely play NEXT?", and a wrong guess costs bandwidth, so the
 * model must be small, explainable and able to say "I don't know" (see `confidentPrediction`).
 */

/** One counted play, oldest or newest first: the order does not matter. */
export interface PlayEvent {
  /** Milliseconds since the epoch (when the play counted, ~30 s into the song). */
  at: number;
  infohash: string;
}

export interface NextSongOptions {
  /** "Now", for the recency weighting. */
  now: number;
  /**
   * Two plays further apart than this are not "one after the other" (the person stopped listening in between).
   * Plays count ~30 s into a song, so consecutive plays are about one song length apart; 20 minutes allows long songs.
   */
  maxGapMs?: number;
  /** A transition loses half its weight after this long, like every other taste signal. */
  halfLifeMs?: number;
}

export const DEFAULT_MAX_GAP_MS = 20 * 60 * 1000;

/** Decayed transition weights: `from[a][b]` is how strongly "b after a" was seen; `totals[a]` sums a's row. */
export interface NextSongModel {
  from: Record<string, Record<string, number>>;
  totals: Record<string, number>;
}

export function buildNextSongModel(
  plays: readonly PlayEvent[],
  opts: NextSongOptions,
): NextSongModel {
  const maxGap = opts.maxGapMs ?? DEFAULT_MAX_GAP_MS;
  const halfLife = opts.halfLifeMs ?? HALF_LIFE_MS;
  const sorted = plays
    .filter((p) => Number.isFinite(p.at) && typeof p.infohash === 'string' && p.infohash !== '')
    .slice()
    .sort((a, b) => a.at - b.at);
  const model: NextSongModel = { from: Object.create(null), totals: Object.create(null) };
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1];
    const b = sorted[i];
    // Always defined inside the loop bounds; the checks keep TypeScript's noUncheckedIndexedAccess happy.
    if (!a || !b) continue;
    const gap = b.at - a.at;
    // A song repeating itself is already on the device, so it is never worth predicting.
    if (a.infohash === b.infohash || gap <= 0 || gap > maxGap) continue;
    const w = recencyWeight(opts.now - b.at, halfLife);
    if (w <= 0) continue;
    const row = (model.from[a.infohash] ??= Object.create(null) as Record<string, number>);
    row[b.infohash] = (row[b.infohash] ?? 0) + w;
    model.totals[a.infohash] = (model.totals[a.infohash] ?? 0) + w;
  }
  return model;
}

export interface Prediction {
  infohash: string;
  /** Share of the times `current` was followed by this song (decayed), 0 to 1. */
  probability: number;
  /** How much evidence there is: roughly "how many recent times", after decay. */
  weight: number;
}

/** Songs that followed `current`, most likely first (ties by infohash, so the answer is stable). */
export function predictNext(
  model: NextSongModel,
  current: string,
  opts: { exclude?: Iterable<string>; limit?: number } = {},
): Prediction[] {
  const row = model.from[current];
  const total = model.totals[current] ?? 0;
  if (!row || total <= 0) return [];
  const skip = new Set(opts.exclude ?? []);
  const out: Prediction[] = [];
  for (const [infohash, weight] of Object.entries(row)) {
    if (skip.has(infohash)) continue;
    out.push({ infohash, weight, probability: weight / total });
  }
  out.sort((x, y) => y.probability - x.probability || (x.infohash < y.infohash ? -1 : 1));
  return opts.limit !== undefined ? out.slice(0, Math.max(0, opts.limit)) : out;
}

export interface Confidence {
  /** The guess must be at least this likely. */
  minProbability: number;
  /** And seen at least about this many (recent) times, so one accident is not a habit. */
  minWeight: number;
}

/**
 * Chosen with the simulator (`docs/sim-results-prefetch.md`): looser settings make a few more songs start instantly
 * but waste noticeably more data on wrong guesses; this is the middle of the curve.
 */
export const DEFAULT_CONFIDENCE: Confidence = { minProbability: 0.5, minWeight: 2 };

/** The top prediction if the model is sure enough to spend bandwidth on it, else null ("I don't know"). */
export function confidentPrediction(
  predictions: readonly Prediction[],
  c: Confidence = DEFAULT_CONFIDENCE,
): Prediction | null {
  const top = predictions[0];
  if (!top || top.probability < c.minProbability || top.weight < c.minWeight) return null;
  return top;
}
