//! "flaky-mirrors": how fast does a play find a working web source when a song has several hosts of
//! different quality? It compares the old fixed order with the ranked, hedged choice the apps use now.
//!
//! The ranking and the health record are the real core functions. The network is modelled: each host has a
//! latency distribution, random failures and outages. The hedged race is replayed as events by
//! [`simulate_race`]; a test checks that it agrees with the real `race_sources`.

use std::collections::BTreeMap;

use swarmplay_core::{
    fetch::{
        ScoreOptions, SourceStatsMap, rank_sources, record_failure, record_success, source_key,
    },
    metrics::percentile,
};

use crate::{
    report::{fmt, row},
    rng::Rng,
};

#[derive(Debug, Clone)]
pub struct HostModel {
    pub url: &'static str,
    /// Median time to answer, ms.
    pub median_ms: f64,
    /// Spread of the log-normal latency. 0 is always the median.
    pub sigma: f64,
    /// Chance that a request fails while the host is up.
    pub fail_rate: f64,
    /// Down periods in minutes: [start, end).
    pub outages: Vec<(usize, usize)>,
    /// While down: chance that a request fails fast and does not hang until the timeout.
    pub fast_fail_when_down: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ProbeResult {
    pub ok: bool,
    /// Time until it answered or gave up.
    pub ms: f64,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct RaceResult {
    pub winner: Option<String>,
    /// Time until a source answered, or until every source had failed.
    pub ms: f64,
    pub requests: usize,
    /// Outcomes that arrived before the race was decided, which is what the app records.
    pub outcomes: Vec<(String, ProbeResult)>,
}

/// Replays the core's `race_sources` as events, with at most two probes at once.
pub fn simulate_race(
    order: &[String],
    mut probe: impl FnMut(&str) -> ProbeResult,
    hedge_ms: f64,
) -> RaceResult {
    let mut out = RaceResult::default();
    let mut waiting = order.iter();
    let mut running: Vec<(f64, &String, ProbeResult)> = Vec::new();
    let mut hedges: Vec<f64> = Vec::new();
    let mut t = 0.0;
    loop {
        if running.len() < 2
            && let Some(url) = waiting.next()
        {
            let r = probe(url);
            out.requests += 1;
            running.push((t + r.ms, url, r));
            hedges.push(t + hedge_ms);
        }
        let Some(first) = (0..running.len()).min_by(|a, b| running[*a].0.total_cmp(&running[*b].0))
        else {
            out.ms = t;
            return out;
        };
        let hedge = (0..hedges.len()).min_by(|a, b| hedges[*a].total_cmp(&hedges[*b]));
        if let Some(h) = hedge.filter(|h| hedges[*h] < running[first].0) {
            t = hedges.remove(h);
            continue;
        }
        let (end, url, r) = running.remove(first);
        t = end;
        out.outcomes.push((url.clone(), r));
        if r.ok {
            return RaceResult { winner: Some(url.clone()), ms: t, ..out };
        }
    }
}

/// The old behaviour: one source at a time, each until it answers or times out.
pub fn sequential(order: &[String], mut probe: impl FnMut(&str) -> ProbeResult) -> RaceResult {
    let mut out = RaceResult::default();
    for url in order {
        let r = probe(url);
        out.ms += r.ms;
        out.requests += 1;
        out.outcomes.push((url.clone(), r));
        if r.ok {
            out.winner = Some(url.clone());
            break;
        }
    }
    out
}

#[derive(Debug, Clone, Copy)]
pub enum Choice {
    /// The publisher's order, one at a time.
    Fixed,
    /// Ranked by the health record and hedged.
    Ranked { hedge_ms: f64, failure_penalty_ms: f64 },
}

#[derive(Debug, Clone, Copy)]
pub struct Strategy {
    pub name: &'static str,
    pub choice: Choice,
}

const fn ranked(name: &'static str, hedge_ms: f64, failure_penalty_ms: f64) -> Strategy {
    Strategy { name, choice: Choice::Ranked { hedge_ms, failure_penalty_ms } }
}

pub const SOURCE_STRATEGIES: [Strategy; 6] = [
    Strategy { name: "fixed order, one at a time (before 0038)", choice: Choice::Fixed },
    ranked("ranked, hedge 100 ms", 100.0, 3000.0),
    ranked("ranked, hedge 300 ms (default)", 300.0, 3000.0),
    ranked("ranked, hedge 600 ms", 600.0, 3000.0),
    ranked("ranked, hedge 300 ms, penalty 1000", 300.0, 1000.0),
    ranked("ranked, hedge 300 ms, penalty 6000", 300.0, 6000.0),
];

#[derive(Debug, Clone)]
pub struct SourceSimConfig {
    pub seed: u32,
    pub hours: usize,
    pub devices: usize,
    /// Minutes between plays on one device.
    pub play_every_min: usize,
    pub probe_timeout_ms: f64,
    pub hosts: Vec<HostModel>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SourceSimResult {
    pub strategy: &'static str,
    pub plays: usize,
    /// Ms until a working source answered, over the plays that found one.
    pub p50: Option<f64>,
    pub p95: Option<f64>,
    /// Plays where no source answered.
    pub failed_pct: f64,
    pub requests_per_play: f64,
    /// Share of plays each host served, in catalog order.
    pub served: Vec<(&'static str, f64)>,
}

pub fn probe_host(h: &HostModel, at_min: usize, timeout_ms: f64, rng: &mut Rng) -> ProbeResult {
    if h.outages.iter().any(|(a, b)| (*a..*b).contains(&at_min)) {
        let fast = rng.chance(h.fast_fail_when_down);
        let ms = if fast { 150.0 + rng.unit() * 300.0 } else { timeout_ms };
        return ProbeResult { ok: false, ms: ms.min(timeout_ms) };
    }
    let u = rng.unit().max(1e-12);
    let ms = h.median_ms * libm::exp(h.sigma * rng.normal_from(u));
    if ms >= timeout_ms {
        return ProbeResult { ok: false, ms: timeout_ms };
    }
    ProbeResult { ok: !rng.chance(h.fail_rate), ms }
}

pub fn run_source_sim(cfg: &SourceSimConfig, strategy: Strategy) -> SourceSimResult {
    let urls: Vec<String> = cfg.hosts.iter().map(|h| h.url.to_owned()).collect();
    let host = |url: &str| cfg.hosts.iter().find(|h| h.url == url).expect("a listed host");
    let mut times = Vec::new();
    let mut served: BTreeMap<String, usize> = BTreeMap::new();
    let (mut plays, mut requests) = (0, 0);
    for d in 0..cfg.devices as u32 {
        // The same network draws for every strategy, so they are compared on equal terms.
        let mut rng = Rng::new(cfg.seed.wrapping_mul(7919).wrapping_add(d));
        let mut stats = SourceStatsMap::new();
        let offset = rng.int(0, cfg.play_every_min - 1);
        for min in (offset..cfg.hours * 60).step_by(cfg.play_every_min) {
            let now = min as f64 * 60_000.0;
            let probe = |url: &str| probe_host(host(url), min, cfg.probe_timeout_ms, &mut rng);
            let r = match strategy.choice {
                Choice::Fixed => sequential(&urls, probe),
                Choice::Ranked { hedge_ms, failure_penalty_ms } => {
                    let score = ScoreOptions { failure_penalty_ms, ..Default::default() };
                    let order = rank_sources(&urls, &stats, now, &score);
                    let r = simulate_race(&order, probe, hedge_ms.min(cfg.probe_timeout_ms));
                    for (url, o) in &r.outcomes {
                        let key = source_key(url).expect("a valid address");
                        let prev = stats.get(&key);
                        let next = if o.ok {
                            record_success(prev, o.ms)
                        } else {
                            record_failure(prev, now)
                        };
                        stats.insert(key, next);
                    }
                    r
                }
            };
            plays += 1;
            requests += r.requests;
            if let Some(winner) = r.winner {
                times.push(r.ms);
                *served.entry(winner).or_default() += 1;
            }
        }
    }
    let per_play = |n: usize| n as f64 / plays.max(1) as f64;
    SourceSimResult {
        strategy: strategy.name,
        plays,
        p50: percentile(&times, 50.0),
        p95: percentile(&times, 95.0),
        failed_pct: per_play(plays - times.len()) * 100.0,
        requests_per_play: per_play(requests),
        served: cfg
            .hosts
            .iter()
            .map(|h| (h.url, per_play(served.get(h.url).copied().unwrap_or(0)) * 100.0))
            .collect(),
    }
}

/// Random outages each day, plus an optional nightly one.
fn outages(
    rng: &mut Rng,
    hours: usize,
    per_day: usize,
    (min, max): (usize, usize),
    nightly: Option<(usize, usize)>,
) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    for day in (0..hours * 60).step_by(1440) {
        out.extend(nightly.map(|(a, b)| (day + a, day + b)));
        for _ in 0..per_day {
            let start = day + rng.int(0, 1439);
            out.push((start, start + rng.int(min, max)));
        }
    }
    out
}

/// Three hosts like a real channel: the publisher's Mac behind a tunnel (slow and asleep at night), a
/// friend's server (medium and flaky) and the static site (fast and steady). The publisher lists the worst
/// first.
pub fn flaky_mirrors_config(seed: u32, hours: usize, devices: usize) -> SourceSimConfig {
    let mut rng = Rng::new(seed);
    SourceSimConfig {
        seed,
        hours,
        devices,
        play_every_min: 4,
        probe_timeout_ms: 4000.0,
        hosts: vec![
            HostModel {
                url: "https://mac.tunnel.example/song",
                median_ms: 450.0,
                sigma: 0.6,
                fail_rate: 0.02,
                outages: outages(&mut rng, hours, 2, (20, 60), Some((60, 420))),
                fast_fail_when_down: 0.5,
            },
            HostModel {
                url: "https://friend.example/song",
                median_ms: 250.0,
                sigma: 0.5,
                fail_rate: 0.08,
                outages: outages(&mut rng, hours, 3, (10, 30), None),
                fast_fail_when_down: 0.3,
            },
            HostModel {
                url: "https://site.example/song",
                median_ms: 120.0,
                sigma: 0.4,
                fail_rate: 0.003,
                outages: vec![],
                fast_fail_when_down: 1.0,
            },
        ],
    }
}

pub fn source_table(rows: &[SourceSimResult]) -> String {
    let hosts = rows.first().map(|r| r.served.clone()).unwrap_or_default();
    let mut head: Vec<String> =
        ["Strategy", "Plays", "Start p50", "Start p95", "No source", "Requests/play"]
            .map(String::from)
            .to_vec();
    head.extend(hosts.iter().map(|(url, _)| {
        let name = url.trim_start_matches("https://").split('.').next().unwrap_or_default();
        format!("Served by {name}")
    }));
    let mut out = format!("{}\n|---|{}", row(&head), "---:|".repeat(head.len() - 1));
    for r in rows {
        let mut cells = vec![
            r.strategy.to_owned(),
            r.plays.to_string(),
            fmt(r.p50, 0, " ms"),
            fmt(r.p95, 0, " ms"),
            fmt(Some(r.failed_pct), 2, "%"),
            fmt(Some(r.requests_per_play), 2, ""),
        ];
        cells.extend(r.served.iter().map(|(_, share)| fmt(Some(*share), 1, "%")));
        out.push('\n');
        out += &row(&cells);
    }
    out
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use swarmplay_core::fetch::{ProbeOutcome, RaceOptions, race_sources};
    use tokio::time::{Instant, sleep};

    use super::*;

    type Plan = [(&'static str, bool, f64)];

    fn order(plan: &Plan) -> Vec<String> {
        plan.iter().map(|p| p.0.to_owned()).collect()
    }

    fn fixed(plan: &Plan) -> impl FnMut(&str) -> ProbeResult {
        |url| {
            let (_, ok, ms) = *plan.iter().find(|p| p.0 == url).unwrap();
            ProbeResult { ok, ms }
        }
    }

    fn race(plan: &Plan) -> (Option<String>, f64, usize) {
        let r = simulate_race(&order(plan), fixed(plan), 300.0);
        (r.winner, r.ms, r.requests)
    }

    #[test]
    fn a_slow_leader_is_overtaken_by_the_backup() {
        let r = race(&[("a", true, 2000.0), ("b", true, 100.0)]);
        assert_eq!(r, (Some("b".into()), 400.0, 2));
    }

    #[test]
    fn a_fast_failure_starts_the_next_source_at_once() {
        let r = race(&[("a", false, 50.0), ("b", false, 50.0), ("c", true, 100.0)]);
        assert_eq!(r, (Some("c".into()), 200.0, 3));
    }

    #[test]
    fn says_when_every_source_has_failed() {
        assert_eq!(race(&[("a", false, 4000.0), ("b", false, 4000.0)]), (None, 4300.0, 2));
        assert_eq!(race(&[]), (None, 0.0, 0));
    }

    #[tokio::test(start_paused = true)]
    async fn agrees_with_the_real_race_on_winner_and_time() {
        let mut rng = Rng::new(3);
        for _ in 0..200 {
            let plan = ["a", "b", "c"].map(|u| {
                let ok = rng.chance(0.6);
                (u, ok, rng.range(20.0, 1500.0).round())
            });
            let (winner, ms, _) = race(&plan);
            let probe = |url: String| {
                let r = fixed(&plan)(&url);
                async move {
                    sleep(Duration::from_millis(r.ms as u64)).await;
                    ProbeOutcome { ok: r.ok, ms: r.ms }
                }
            };
            let t0 = Instant::now();
            let opts = RaceOptions::new(Duration::from_millis(300));
            let real = race_sources(&order(&plan), probe, &opts, |_, _| {}).await.unwrap();
            assert_eq!((real, t0.elapsed().as_millis() as f64), (winner, ms), "{plan:?}");
        }
    }

    #[test]
    fn sequential_adds_up_the_waits() {
        let plan = [("a", false, 4000.0), ("b", true, 100.0)];
        let r = sequential(&order(&plan), fixed(&plan));
        assert_eq!((r.winner.as_deref(), r.ms, r.requests), (Some("b"), 4100.0, 2));
    }

    #[test]
    fn a_host_that_is_down_fails() {
        let h = HostModel {
            url: "https://x",
            median_ms: 100.0,
            sigma: 0.0,
            fail_rate: 0.0,
            outages: vec![(10, 20)],
            fast_fail_when_down: 0.0,
        };
        let at = |min| probe_host(&h, min, 4000.0, &mut Rng::new(1));
        assert_eq!(at(15), ProbeResult { ok: false, ms: 4000.0 });
        assert_eq!(at(25), ProbeResult { ok: true, ms: 100.0 });
    }

    #[test]
    fn ranking_and_hedging_beat_the_fixed_order() {
        let cfg = flaky_mirrors_config(1, 24, 10);
        let [fixed, _, ranked, ..] = SOURCE_STRATEGIES.map(|s| run_source_sim(&cfg, s));
        assert_eq!(run_source_sim(&cfg, SOURCE_STRATEGIES[2]), ranked, "deterministic");
        assert!(ranked.p95 < fixed.p95 && ranked.failed_pct <= fixed.failed_pct);
    }
}
