//! Which web source to try first: a small, per-device health record of every host that served (or failed to
//! serve) a song, and a pure ranking over it.
//!
//! - Per host and not per URL: songs on the same host share its uplink and its outages.
//! - An EWMA of latency weights recent measurements more, while one slow request does not erase a long good
//!   history.
//! - A failing host cools down and is tried last for a while, but it is never removed. A song whose only
//!   source had a blip still plays. Unknown hosts keep the publisher's order.

use std::{collections::BTreeMap, sync::Mutex};

use serde::{Deserialize, Serialize};
use url::Url;

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceStats {
    /// Probes or downloads that answered.
    pub successes: u32,
    /// Probes or downloads that failed or timed out.
    pub failures: u32,
    /// Failures since the last success: they set the length of the cooldown.
    pub consecutive_failures: u32,
    /// Smoothed time to answer in ms, or `None` before the first success.
    pub ewma_ms: Option<f64>,
    /// When the last failure happened (ms since the epoch).
    pub last_failure_at: Option<f64>,
}

/// Keyed by host origin (see [`source_key`]).
pub type SourceStatsMap = BTreeMap<String, SourceStats>;

pub const EWMA_ALPHA: f64 = 0.3;
/// Assumed latency for a host we have never heard from: middling, so a fast known host beats it.
pub const UNKNOWN_LATENCY_MS: f64 = 800.0;
/// Cooldown after a failure. It doubles with each consecutive failure up to `MAX_COOLDOWN_MS`.
pub const BASE_COOLDOWN_MS: f64 = 30_000.0;
pub const MAX_COOLDOWN_MS: f64 = 600_000.0;
/// What a failure rate of 1 costs in "virtual latency", so flaky hosts rank below steady ones.
pub const FAILURE_PENALTY_MS: f64 = 3000.0;
/// Added while a host cools down, so it always ranks below hosts that do not.
const COOLDOWN_PENALTY_MS: f64 = 1_000_000.0;

/// The key a URL's health is stored under: its origin (scheme, host and port).
pub fn source_key(url: &str) -> Option<String> {
    Url::parse(url).ok().map(|u| u.origin().ascii_serialization())
}

pub fn record_success(prev: Option<&SourceStats>, latency_ms: f64) -> SourceStats {
    let prev = prev.copied().unwrap_or_default();
    let ms = if latency_ms.is_finite() { latency_ms.max(0.0) } else { 0.0 };
    SourceStats {
        successes: prev.successes + 1,
        consecutive_failures: 0,
        ewma_ms: Some(prev.ewma_ms.map_or(ms, |e| EWMA_ALPHA * ms + (1.0 - EWMA_ALPHA) * e)),
        ..prev
    }
}

pub fn record_failure(prev: Option<&SourceStats>, now: f64) -> SourceStats {
    let prev = prev.copied().unwrap_or_default();
    SourceStats {
        failures: prev.failures + 1,
        consecutive_failures: prev.consecutive_failures + 1,
        last_failure_at: Some(now),
        ..prev
    }
}

pub fn cooldown_ms(s: &SourceStats) -> f64 {
    match s.consecutive_failures {
        0 => 0.0,
        n => (BASE_COOLDOWN_MS * f64::from(n - 1).exp2()).min(MAX_COOLDOWN_MS),
    }
}

pub fn in_cooldown(s: Option<&SourceStats>, now: f64) -> bool {
    s.is_some_and(|s| s.last_failure_at.is_some_and(|at| now - at < cooldown_ms(s)))
}

/// Tunable weights. The simulator sweeps them; apps use the defaults.
#[derive(Debug, Clone, Copy)]
pub struct ScoreOptions {
    pub failure_penalty_ms: f64,
    pub unknown_latency_ms: f64,
}

impl Default for ScoreOptions {
    fn default() -> Self {
        Self { failure_penalty_ms: FAILURE_PENALTY_MS, unknown_latency_ms: UNKNOWN_LATENCY_MS }
    }
}

/// Expected cost of trying this source, in "virtual ms". Lower is better.
pub fn score_source(s: Option<&SourceStats>, now: f64, opts: &ScoreOptions) -> f64 {
    let Some(s) = s else { return opts.unknown_latency_ms };
    let total = s.successes + s.failures;
    let failure_rate = if total > 0 { f64::from(s.failures) / f64::from(total) } else { 0.0 };
    let cooling = if in_cooldown(Some(s), now) { COOLDOWN_PENALTY_MS } else { 0.0 };
    s.ewma_ms.unwrap_or(opts.unknown_latency_ms) + failure_rate * opts.failure_penalty_ms + cooling
}

/// Order a song's sources best first. Equal scores keep the publisher's order, so the primary stays first
/// until this device has learned something.
pub fn rank_sources<S: AsRef<str>>(
    urls: &[S],
    stats: &SourceStatsMap,
    now: f64,
    opts: &ScoreOptions,
) -> Vec<String> {
    let mut scored: Vec<(f64, &str)> = urls
        .iter()
        .map(|url| {
            let known = source_key(url.as_ref()).and_then(|k| stats.get(&k));
            (score_source(known, now, opts), url.as_ref())
        })
        .collect();
    scored.sort_by(|a, b| a.0.total_cmp(&b.0)); // a stable sort
    scored.into_iter().map(|(_, url)| url.to_owned()).collect()
}

/// Where a transport reads and writes host health. An app persists it; tests keep it in memory.
pub trait SourceStatsStore: Send + Sync {
    fn snapshot(&self) -> SourceStatsMap;
    fn update(&self, key: &str, change: &dyn Fn(Option<&SourceStats>) -> SourceStats);
}

#[derive(Debug, Default)]
pub struct MemoryStatsStore(Mutex<SourceStatsMap>);

impl MemoryStatsStore {
    pub fn new(initial: SourceStatsMap) -> Self {
        Self(Mutex::new(initial))
    }
}

impl SourceStatsStore for MemoryStatsStore {
    fn snapshot(&self) -> SourceStatsMap {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn update(&self, key: &str, change: &dyn Fn(Option<&SourceStats>) -> SourceStats) {
        let mut map = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let next = change(map.get(key));
        map.insert(key.to_owned(), next);
    }
}

#[cfg(test)]
mod tests {
    use proptest::prelude::*;

    use super::*;

    const A: &str = "https://a.example/s.m4a";
    const B: &str = "https://b.example/s.m4a";
    const C: &str = "https://c.example/s.m4a";

    fn stats<const N: usize>(rows: [(&str, SourceStats); N]) -> SourceStatsMap {
        rows.into_iter().map(|(u, s)| (source_key(u).unwrap(), s)).collect()
    }

    fn rank(urls: &[&str], s: &SourceStatsMap, now: f64) -> Vec<String> {
        rank_sources(urls, s, now, &ScoreOptions::default())
    }

    /// 1 of 3 attempts failed, and it is not cooling down any more.
    fn flaky() -> SourceStats {
        let s = record_failure(Some(&record_success(None, 100.0)), 0.0);
        record_success(Some(&s), 100.0)
    }

    #[test]
    fn keys_by_origin_so_every_file_on_a_host_shares_its_health() {
        assert_eq!(
            source_key("https://a.example/x/1.mp3"),
            source_key("https://a.example/y/2.mp3")
        );
        assert_eq!(source_key("http://h:80/a").unwrap(), "http://h");
        assert_eq!(source_key("not a url"), None);
    }

    #[test]
    fn smooths_latency_and_resets_consecutive_failures_on_success() {
        let s = record_success(None, 100.0);
        assert_eq!(s.ewma_ms, Some(100.0));
        let s = record_success(Some(&s), 200.0);
        assert!((s.ewma_ms.unwrap() - 130.0).abs() < 1e-9);
        let s = record_failure(Some(&s), 0.0);
        assert_eq!(s.consecutive_failures, 1);
        let s = record_success(Some(&s), 100.0);
        assert_eq!((s.successes, s.failures, s.consecutive_failures), (3, 1, 0));
    }

    #[test]
    fn cools_down_longer_after_each_failure_up_to_a_cap() {
        let mut s = SourceStats::default();
        assert_eq!(cooldown_ms(&s), 0.0);
        s = record_failure(Some(&s), 1000.0);
        assert_eq!(cooldown_ms(&s), BASE_COOLDOWN_MS);
        s = record_failure(Some(&s), 1000.0);
        assert_eq!(cooldown_ms(&s), 2.0 * BASE_COOLDOWN_MS);
        for _ in 0..20 {
            s = record_failure(Some(&s), 1000.0);
        }
        assert!(in_cooldown(Some(&s), 1000.0 + MAX_COOLDOWN_MS - 1.0));
        assert!(!in_cooldown(Some(&s), 1000.0 + MAX_COOLDOWN_MS));
    }

    #[test]
    fn keeps_the_publisher_order_until_something_is_known() {
        assert_eq!(rank(&[A, B, C], &SourceStatsMap::new(), 0.0), [A, B, C]);
        let s = stats([(A, record_success(None, 900.0)), (B, record_success(None, 80.0))]);
        assert_eq!(rank(&[A, B], &s, 0.0), [B, A]);
    }

    #[test]
    fn tries_a_host_that_just_failed_last_then_forgives_it() {
        let fast_but_failed = record_failure(Some(&record_success(None, 10.0)), 0.0);
        let s = stats([(A, fast_but_failed), (B, record_success(None, 3000.0))]);
        assert_eq!(rank(&[A, B, C], &s, 1.0), [C, B, A]);
        assert_eq!(rank(&[A, B], &s, BASE_COOLDOWN_MS + 1.0), [A, B]);
    }

    #[test]
    fn ranks_a_flaky_host_below_a_steady_one_and_the_penalty_can_be_tuned() {
        let s = stats([(A, flaky()), (B, record_success(None, 100.0))]);
        assert_eq!(rank(&[A, B], &s, 0.0), [B, A]);
        let s = stats([(A, flaky()), (B, record_success(None, 600.0))]);
        assert_eq!(rank(&[A, B], &s, 0.0), [B, A]);
        let mild = ScoreOptions { failure_penalty_ms: 300.0, ..Default::default() };
        assert_eq!(rank_sources(&[A, B], &s, 0.0, &mild), [A, B]);
    }

    type Event = (usize, bool, u32, u32);

    fn history(mut events: Vec<Event>) -> SourceStatsMap {
        events.sort_by_key(|e| e.3);
        let store = MemoryStatsStore::default();
        for (host, ok, ms, at) in events {
            store.update(&format!("https://h{host}.example"), &|p| {
                if ok { record_success(p, f64::from(ms)) } else { record_failure(p, f64::from(at)) }
            });
        }
        store.snapshot()
    }

    proptest! {
        #[test]
        fn ranking_is_a_permutation_with_cooling_hosts_last(
            events in prop::collection::vec((0..4usize, any::<bool>(), 0..20_000u32, 0..3_600_000u32), 0..60),
            hosts in Just(vec![0, 1, 2, 3]).prop_shuffle(),
            n in 1..=4usize,
            now in 0..7_200_000u32,
        ) {
            let now = f64::from(now);
            let urls: Vec<_> = hosts[..n].iter().map(|h| format!("https://h{h}.example/song")).collect();
            let s = history(events);
            let ranked = rank_sources(&urls, &s, now, &ScoreOptions::default());
            let (mut a, mut b) = (ranked.clone(), urls.clone());
            a.sort();
            b.sort();
            prop_assert_eq!(a, b);
            let cooling: Vec<_> =
                ranked.iter().map(|u| in_cooldown(s.get(&source_key(u).unwrap()), now)).collect();
            prop_assert!(cooling.is_sorted(), "a cooling host ranked above one that is not");
        }
    }
}
