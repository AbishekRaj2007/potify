import { percentile, predict } from '@swarmplay/core';
import { Rng } from './rng';

/**
 * "predictive-prefetch": how often does the next song start instantly, and how much data do wrong guesses waste,
 * when the player warms up (a) nothing, (b) only the queue's next song, or (c) the queue's next song plus the
 * on-device model's guess (core `predict`), at a few confidence levels?
 *
 * The model and the decision are the REAL core functions, fed with each listener's own simulated play history. The
 * listening itself is modelled: every listener has personal habits ("after this song I usually put on that one"),
 * sometimes listens through a queue (an album or a playlist, in order) and sometimes picks songs by hand. A song the
 * device already holds starts from the cache; a warmed-up song starts nearly instantly; anything else starts cold.
 */

export interface PrefetchSimConfig {
  seed: number;
  listeners: number;
  days: number;
  /** Songs in the catalog. */
  songs: number;
  /** Chance a session is played through a queue (an album or playlist) rather than song by song. */
  queueShare: number;
  /** Chance, at each song of a queued session, that the listener leaves the queue for a habit. */
  leaveQueue: number;
  /** Chance a hand-picked song follows the listener's habit (otherwise it is any song). */
  habitStrength: number;
  /** Songs the device keeps (a simple LRU stand-in for CacheManager). */
  cacheSongs: number;
  /** Bytes a warm-up downloads (the head of the file: 8 pieces). */
  warmBytes: number;
}

export interface PrefetchStrategy {
  name: string;
  queue: boolean;
  /** Guess with this confidence; omitted = no guessing. */
  guess?: predict.Confidence;
}

export interface PrefetchSimResult {
  strategy: string;
  plays: number;
  /** Starts served by the cache or a warm-up, %. */
  instantPct: number;
  startP50: number | null;
  startP95: number | null;
  /** Warm-ups (queue + guesses) per play. */
  warmupsPerPlay: number;
  /** Guesses made, and the share that were the song actually played next. */
  guesses: number;
  guessHitPct: number | null;
  /** Data downloaded for warm-ups that were not played next, MB per 100 plays. */
  wastedMbPer100: number;
}

export const PREFETCH_STRATEGIES: PrefetchStrategy[] = [
  { name: 'no warm-up', queue: false },
  { name: 'queue only (before 0040)', queue: true },
  {
    name: 'queue + guess, loose (p 0.25, w 1)',
    queue: true,
    guess: { minProbability: 0.25, minWeight: 1 },
  },
  {
    name: 'queue + guess, p 0.4, w 1.5',
    queue: true,
    guess: { minProbability: 0.4, minWeight: 1.5 },
  },
  { name: 'queue + guess, default (p 0.5, w 2)', queue: true, guess: predict.DEFAULT_CONFIDENCE },
  {
    name: 'queue + guess, strict (p 0.6, w 3)',
    queue: true,
    guess: { minProbability: 0.6, minWeight: 3 },
  },
];

export function predictivePrefetchConfig(opts: {
  seed: number;
  listeners: number;
  days?: number;
}): PrefetchSimConfig {
  return {
    seed: opts.seed,
    listeners: opts.listeners,
    days: opts.days ?? 30,
    songs: 60,
    queueShare: 0.45,
    leaveQueue: 0.15,
    habitStrength: 0.65,
    cacheSongs: 12,
    warmBytes: 8 * 256 * 1024,
  };
}

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

/** Start time of one song, ms: cache, warmed-up, or cold (log-normal around 1.2 s, as the swarm sim measures). */
function startMs(kind: 'cache' | 'warm' | 'cold', rng: Rng): number {
  if (kind === 'cache') return 40 + rng.range(0, 40);
  if (kind === 'warm') return 120 + rng.range(0, 120);
  const z = Math.sqrt(-2 * Math.log(1 - rng.next())) * Math.cos(2 * Math.PI * rng.next());
  return Math.min(10_000, 1200 * Math.exp(0.5 * z));
}

/** A listener's habits: for each song, the one they like to put on after it (their personal "next"). */
function habits(cfg: PrefetchSimConfig, rng: Rng): number[] {
  return Array.from({ length: cfg.songs }, () => rng.zipf(cfg.songs));
}

/**
 * Runs every listener through `days` of sessions. Uses separate random streams for the listening (identical for every
 * strategy, so strategies are compared on the same plays) and for start times.
 */
export function runPrefetchSim(
  cfg: PrefetchSimConfig,
  strategy: PrefetchStrategy,
): PrefetchSimResult {
  const starts: number[] = [];
  let instant = 0;
  let warmups = 0;
  let guesses = 0;
  let guessHits = 0;
  let wasted = 0;

  for (let l = 0; l < cfg.listeners; l++) {
    const life = new Rng(cfg.seed * 1000 + l); // the listening: the same for every strategy
    const timing = new Rng(cfg.seed * 7919 + l);
    const habit = habits(cfg, life);
    const history: predict.PlayEvent[] = [];
    const cache: number[] = []; // LRU, most recent last

    for (let d = 0; d < cfg.days; d++) {
      const sessions = life.int(1, 2);
      for (let s = 0; s < sessions; s++) {
        let t = d * DAY + life.int(7, 22) * 60 * MIN + s * 3 * 60 * MIN;
        const queued = life.chance(cfg.queueShare);
        const len = life.int(3, 10);
        // A queued session is an album: consecutive songs starting somewhere popular.
        const albumStart = life.zipf(cfg.songs);
        let cur = queued ? albumStart : life.zipf(cfg.songs);
        let warmed = new Set<number>();
        let inQueue = queued;
        for (let i = 0; i < len; i++) {
          // ---- start `cur` ----
          const kind = cache.includes(cur) ? 'cache' : warmed.has(cur) ? 'warm' : 'cold';
          if (kind !== 'cold') instant++;
          starts.push(startMs(kind, timing));
          for (const w of warmed) if (w !== cur) wasted += cfg.warmBytes;
          const at = t + 30_000; // a play counts ~30 s in
          history.push({ at, infohash: String(cur) });
          const ci = cache.indexOf(cur);
          if (ci >= 0) cache.splice(ci, 1);
          cache.push(cur);
          if (cache.length > cfg.cacheSongs) cache.shift();

          // ---- what comes next ----
          const queueNext = inQueue && i < len - 1 ? (cur + 1) % cfg.songs : null;
          let next: number;
          if (queueNext !== null && !life.chance(cfg.leaveQueue)) next = queueNext;
          else {
            inQueue = false;
            next = life.chance(cfg.habitStrength) ? (habit[cur] ?? 0) : life.zipf(cfg.songs);
            if (next === cur) next = (cur + 1 + life.int(0, cfg.songs - 2)) % cfg.songs;
          }

          // ---- warm-ups, decided before the next song is known ----
          warmed = new Set<number>();
          if (strategy.queue && queueNext !== null && !cache.includes(queueNext)) {
            warmed.add(queueNext);
            warmups++;
          }
          if (strategy.guess) {
            const model = predict.buildNextSongModel(history, { now: at });
            const pick = predict.choosePredictedPrefetch({
              model,
              current: String(cur),
              queueNext: queueNext === null ? null : String(queueNext),
              isCached: (h) => cache.includes(Number(h)),
              isAllowed: () => true,
              confidence: strategy.guess,
            });
            if (pick !== null) {
              guesses++;
              warmups++;
              warmed.add(Number(pick));
              if (Number(pick) === next) guessHits++;
            }
          }
          if (i === len - 1) for (const w of warmed) wasted += cfg.warmBytes; // the session ends: nothing played next
          t += life.int(3, 5) * MIN;
          cur = next;
        }
      }
    }
  }

  const plays = starts.length;
  return {
    strategy: strategy.name,
    plays,
    instantPct: plays ? (100 * instant) / plays : 0,
    startP50: percentile(starts, 50),
    startP95: percentile(starts, 95),
    warmupsPerPlay: plays ? warmups / plays : 0,
    guesses,
    guessHitPct: guesses ? (100 * guessHits) / guesses : null,
    wastedMbPer100: plays ? (wasted / (1024 * 1024) / plays) * 100 : 0,
  };
}

export function prefetchTable(rows: PrefetchSimResult[]): string {
  const f = (n: number | null, d = 0, u = '') => (n === null ? 'n/a' : `${n.toFixed(d)}${u}`);
  const head =
    '| Strategy | Plays | Instant starts | Start p50 | Start p95 | Warm-ups/play | Guesses | Guess right | Wasted per 100 plays |';
  const sep = '|---|---:|---:|---:|---:|---:|---:|---:|---:|';
  const lines = rows.map(
    (r) =>
      `| ${r.strategy} | ${r.plays} | ${f(r.instantPct, 1, '%')} | ${f(r.startP50, 0, ' ms')} | ${f(r.startP95, 0, ' ms')} | ${f(r.warmupsPerPlay, 2)} | ${r.guesses} | ${f(r.guessHitPct, 1, '%')} | ${f(r.wastedMbPer100, 1, ' MB')} |`,
  );
  return [head, sep, ...lines].join('\n');
}
