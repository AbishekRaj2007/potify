//! "predictive-prefetch": how often does the next song start instantly, and how much data do wrong guesses
//! waste, when the player warms up nothing, the queue's next song, or also the on-device model's guess?
//!
//! The model and the decision are the real core functions, fed with each listener's own simulated history.
//! The listening is modelled: every listener has habits ("after this song I put on that one"), sometimes
//! plays an album in order and sometimes picks songs by hand.

use std::collections::{HashSet, VecDeque};

use swarmplay_core::{
    metrics::percentile,
    predict::{Confidence, NextSongModel, PlayEvent, PrefetchChoice, choose_predicted_prefetch},
};

use crate::{
    report::{fmt, row},
    rng::{Rng, Zipf},
};

#[derive(Debug, Clone)]
pub struct PrefetchSimConfig {
    pub seed: u32,
    pub listeners: u32,
    pub days: usize,
    /// Songs in the catalog.
    pub songs: usize,
    /// Chance that a session is an album or playlist played through the queue.
    pub queue_share: f64,
    /// Chance, at each song of such a session, that the listener leaves the queue.
    pub leave_queue: f64,
    /// Chance that a hand-picked song follows the listener's habit.
    pub habit_strength: f64,
    /// Songs the device keeps: a simple stand-in for `CacheManager`.
    pub cache_songs: usize,
    /// Bytes a warm-up downloads (the first 8 pieces of the file).
    pub warm_bytes: u64,
}

impl PrefetchSimConfig {
    pub fn new(seed: u32, listeners: u32, days: usize) -> Self {
        Self {
            seed,
            listeners,
            days,
            songs: 60,
            queue_share: 0.45,
            leave_queue: 0.15,
            habit_strength: 0.65,
            cache_songs: 12,
            warm_bytes: 8 * 256 * 1024,
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct PrefetchStrategy {
    pub name: &'static str,
    pub queue: bool,
    /// Guess with this confidence. `None` means no guessing.
    pub guess: Option<Confidence>,
}

const fn guessing(name: &'static str, min_probability: f64, min_weight: f64) -> PrefetchStrategy {
    PrefetchStrategy { name, queue: true, guess: Some(Confidence { min_probability, min_weight }) }
}

pub const PREFETCH_STRATEGIES: [PrefetchStrategy; 6] = [
    PrefetchStrategy { name: "no warm-up", queue: false, guess: None },
    PrefetchStrategy { name: "queue only (before 0040)", queue: true, guess: None },
    guessing("queue + guess, loose (p 0.25, w 1)", 0.25, 1.0),
    guessing("queue + guess, p 0.4, w 1.5", 0.4, 1.5),
    guessing("queue + guess, default (p 0.5, w 2)", 0.5, 2.0),
    guessing("queue + guess, strict (p 0.6, w 3)", 0.6, 3.0),
];

#[derive(Debug, Clone, PartialEq)]
pub struct PrefetchSimResult {
    pub strategy: &'static str,
    pub plays: usize,
    /// Starts served by the cache or a warm-up, %.
    pub instant_pct: f64,
    pub start_p50: Option<f64>,
    pub start_p95: Option<f64>,
    pub warmups_per_play: f64,
    pub guesses: usize,
    /// Share of the guesses that were the song played next.
    pub guess_hit_pct: Option<f64>,
    /// Data downloaded for warm-ups that were not played next, MB per 100 plays.
    pub wasted_mb_per_100: f64,
}

const MIN: u64 = 60_000;
const DAY: u64 = 24 * 60 * MIN;

#[derive(Clone, Copy, PartialEq)]
enum Start {
    Cache,
    Warm,
    Cold,
}

/// Start time in ms. A cold start is log-normal around 1.2 s, as the swarm model measures.
fn start_ms(kind: Start, rng: &mut Rng) -> f64 {
    match kind {
        Start::Cache => 40.0 + rng.range(0.0, 40.0),
        Start::Warm => 120.0 + rng.range(0.0, 120.0),
        Start::Cold => {
            let u = 1.0 - rng.unit();
            (1200.0 * libm::exp(0.5 * rng.normal_from(u))).min(10_000.0)
        }
    }
}

pub fn run_prefetch_sim(cfg: &PrefetchSimConfig, strategy: PrefetchStrategy) -> PrefetchSimResult {
    let popularity = Zipf::new(cfg.songs);
    let mut starts = Vec::new();
    let (mut instant, mut warmups, mut guesses, mut hits, mut wasted) = (0, 0, 0, 0, 0);

    for l in 0..cfg.listeners {
        // Two random streams: the listening is the same for every strategy, the start times are not.
        let mut life = Rng::new(cfg.seed.wrapping_mul(1000).wrapping_add(l));
        let mut timing = Rng::new(cfg.seed.wrapping_mul(7919).wrapping_add(l));
        let habit: Vec<usize> = (0..cfg.songs).map(|_| popularity.pick(&mut life)).collect();
        let mut history: Vec<PlayEvent> = Vec::new();
        let mut cache: VecDeque<usize> = VecDeque::new(); // most recent last

        for day in 0..cfg.days as u64 {
            for session in 0..life.int(1, 2) as u64 {
                let mut t = day * DAY + life.int(7, 22) as u64 * 60 * MIN + session * 180 * MIN;
                let queued = life.chance(cfg.queue_share);
                let len = life.int(3, 10);
                let album_start = popularity.pick(&mut life);
                let mut cur = if queued { album_start } else { popularity.pick(&mut life) };
                let mut warmed: HashSet<usize> = HashSet::new();
                let mut in_queue = queued;
                for i in 0..len {
                    let last = i == len - 1;
                    // ---- start `cur` ----
                    let kind = if cache.contains(&cur) {
                        Start::Cache
                    } else if warmed.contains(&cur) {
                        Start::Warm
                    } else {
                        Start::Cold
                    };
                    instant += usize::from(kind != Start::Cold);
                    starts.push(start_ms(kind, &mut timing));
                    wasted += warmed.iter().filter(|w| **w != cur).count();
                    let at = (t + 30_000) as f64; // a play counts after about 30 s
                    history.push(PlayEvent { at, infohash: cur.to_string() });
                    cache.retain(|c| *c != cur);
                    cache.push_back(cur);
                    if cache.len() > cfg.cache_songs {
                        cache.pop_front();
                    }

                    // ---- what comes next ----
                    let queue_next = (in_queue && !last).then_some((cur + 1) % cfg.songs);
                    let next = match queue_next {
                        Some(q) if !life.chance(cfg.leave_queue) => q,
                        _ => {
                            in_queue = false;
                            let picked = if life.chance(cfg.habit_strength) {
                                habit[cur]
                            } else {
                                popularity.pick(&mut life)
                            };
                            if picked == cur {
                                (cur + 1 + life.int(0, cfg.songs - 2)) % cfg.songs
                            } else {
                                picked
                            }
                        }
                    };

                    // ---- warm-ups, decided before the next song is known ----
                    warmed.clear();
                    if let Some(q) = queue_next.filter(|q| strategy.queue && !cache.contains(q)) {
                        warmed.insert(q);
                        warmups += 1;
                    }
                    if let Some(confidence) = strategy.guess {
                        let pick = choose_predicted_prefetch(&PrefetchChoice {
                            model: &NextSongModel::build(&history, at),
                            current: &cur.to_string(),
                            queue_next: queue_next.map(|q| q.to_string()).as_deref(),
                            is_cached: &|h| cache.iter().any(|c| c.to_string() == h),
                            is_allowed: &|_| true,
                            confidence,
                        });
                        if let Some(pick) = pick.and_then(|p| p.parse().ok()) {
                            guesses += 1;
                            warmups += 1;
                            warmed.insert(pick);
                            hits += usize::from(pick == next);
                        }
                    }
                    if last {
                        wasted += warmed.len(); // the session ends: nothing is played next
                    }
                    t += life.int(3, 5) as u64 * MIN;
                    cur = next;
                }
            }
        }
    }

    let plays = starts.len();
    let per_play = |n: f64| if plays > 0 { n / plays as f64 } else { 0.0 };
    PrefetchSimResult {
        strategy: strategy.name,
        plays,
        instant_pct: per_play(100.0 * instant as f64),
        start_p50: percentile(&starts, 50.0),
        start_p95: percentile(&starts, 95.0),
        warmups_per_play: per_play(warmups as f64),
        guesses,
        guess_hit_pct: (guesses > 0).then(|| 100.0 * hits as f64 / guesses as f64),
        wasted_mb_per_100: per_play((wasted as u64 * cfg.warm_bytes) as f64 / 1_048_576.0) * 100.0,
    }
}

pub fn prefetch_table(rows: &[PrefetchSimResult]) -> String {
    let mut out = "| Strategy | Plays | Instant starts | Start p50 | Start p95 | Warm-ups/play | \
                   Guesses | Guess right | Wasted per 100 plays |\n\
                   |---|---:|---:|---:|---:|---:|---:|---:|---:|"
        .to_owned();
    for r in rows {
        out.push('\n');
        out += &row(&[
            r.strategy.to_owned(),
            r.plays.to_string(),
            fmt(Some(r.instant_pct), 1, "%"),
            fmt(r.start_p50, 0, " ms"),
            fmt(r.start_p95, 0, " ms"),
            fmt(Some(r.warmups_per_play), 2, ""),
            r.guesses.to_string(),
            fmt(r.guess_hit_pct, 1, "%"),
            fmt(Some(r.wasted_mb_per_100), 1, " MB"),
        ]);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn guessing_adds_instant_starts_and_a_stricter_threshold_wastes_less() {
        let cfg = PrefetchSimConfig::new(3, 8, 20);
        let runs = PREFETCH_STRATEGIES.map(|s| run_prefetch_sim(&cfg, s));
        assert!(runs.iter().all(|r| r.plays == runs[0].plays), "the same songs for everyone");
        let [none, queue, loose, _, default, strict] = &runs;
        assert_eq!(none.wasted_mb_per_100, 0.0);
        assert!(none.instant_pct < queue.instant_pct && queue.instant_pct < default.instant_pct);
        assert!(strict.guesses < loose.guesses && strict.guesses > 0);
        assert!(strict.wasted_mb_per_100 < loose.wasted_mb_per_100);
        assert_eq!(run_prefetch_sim(&cfg, PREFETCH_STRATEGIES[3]), runs[3], "deterministic");
        assert_eq!(prefetch_table(&runs).lines().count(), 2 + runs.len());
    }
}
