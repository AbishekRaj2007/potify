//! Numbers for the Stats page and the simulator, computed from this device's own play log.

use std::collections::{BTreeMap, HashSet};

use serde::Serialize;

use crate::types::{BytesByHost, BytesBySource};

/// Nearest-rank percentile, `p` from 0 to 100.
pub fn percentile(values: &[f64], p: f64) -> Option<f64> {
    let last = values.len().checked_sub(1)?;
    let mut sorted = values.to_vec();
    sorted.sort_by(f64::total_cmp);
    let rank = (p / 100.0 * sorted.len() as f64).ceil() - 1.0;
    Some(sorted[(rank.max(0.0) as usize).min(last)])
}

#[derive(Debug, Clone, Default)]
pub struct PlayEventRow {
    pub source_mix: Option<BytesBySource>,
    /// Web-seed bytes by host. Empty for entries written before hosts were recorded.
    pub web_sources: BytesByHost,
    pub ttfa_ms: Option<f64>,
    pub rebuffers: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetricsSummary {
    pub plays: usize,
    /// Share of network bytes that peers served. Cache hits cost no network, so they do not count.
    pub peer_offload_pct: Option<f64>,
    pub ttfa_p50: Option<f64>,
    pub ttfa_p95: Option<f64>,
    /// Share of plays served fully from the cache.
    pub cache_hit_rate: Option<f64>,
    pub rebuffer_count: u32,
}

fn share(part: f64, whole: f64) -> Option<f64> {
    (whole > 0.0).then(|| part / whole)
}

pub fn summarize_play_events(rows: &[PlayEventRow]) -> MetricsSummary {
    let mixes = || rows.iter().filter_map(|r| r.source_mix);
    let peers: u64 = mixes().map(|m| m.peers).sum();
    let network: u64 = mixes().map(|m| m.peers + m.webseed).sum();
    let hits = mixes().filter(|m| m.cache > 0 && m.peers + m.webseed == 0).count();
    let ttfa: Vec<f64> = rows.iter().filter_map(|r| r.ttfa_ms).filter(|t| *t >= 0.0).collect();
    MetricsSummary {
        plays: rows.len(),
        peer_offload_pct: share(peers as f64, network as f64).map(|s| s * 100.0),
        ttfa_p50: percentile(&ttfa, 50.0),
        ttfa_p95: percentile(&ttfa, 95.0),
        cache_hit_rate: share(hits as f64, rows.len() as f64),
        rebuffer_count: rows.iter().map(|r| r.rebuffers).sum(),
    }
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SourceKind {
    /// This device.
    Cache,
    /// Other listeners.
    Peers,
    /// A web seed, by host. `None` when the host was not recorded.
    Web(Option<String>),
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SourceShare {
    pub source: SourceKind,
    pub bytes: u64,
    /// Share of all bytes, 0 to 100.
    pub pct: f64,
}

/// "Played from": where the bytes of every logged play came from, largest first. Web bytes without a known
/// host are one row, so the shares always add up to the play log's totals.
pub fn summarize_sources(rows: &[PlayEventRow]) -> Vec<SourceShare> {
    let mut sum: BTreeMap<SourceKind, u64> = BTreeMap::new();
    for (row, m) in rows.iter().filter_map(|r| Some((r, r.source_mix?))) {
        *sum.entry(SourceKind::Cache).or_default() += m.cache;
        *sum.entry(SourceKind::Peers).or_default() += m.peers;
        for (host, n) in &row.web_sources {
            *sum.entry(SourceKind::Web(Some(host.clone()))).or_default() += n;
        }
        let credited: u64 = row.web_sources.values().sum();
        *sum.entry(SourceKind::Web(None)).or_default() += m.webseed.saturating_sub(credited);
    }
    let total: u64 = sum.values().sum();
    let mut out: Vec<SourceShare> = sum
        .into_iter()
        .filter(|(_, bytes)| *bytes > 0)
        .map(|(source, bytes)| SourceShare {
            source,
            bytes,
            pct: bytes as f64 / total as f64 * 100.0,
        })
        .collect();
    out.sort_by_key(|s| std::cmp::Reverse(s.bytes));
    out
}

/// Of these (song, live replicas) observations, the share that could be served: by a replica, or by a
/// durable backup.
pub fn availability_pct(rows: &[(&str, usize)], backed_up: &HashSet<&str>) -> Option<f64> {
    let available = rows.iter().filter(|(id, seeders)| *seeders > 0 || backed_up.contains(id));
    share(available.count() as f64, rows.len() as f64).map(|s| s * 100.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(cache: u64, peers: u64, webseed: u64, hosts: &[(&str, u64)]) -> PlayEventRow {
        PlayEventRow {
            source_mix: Some(BytesBySource { cache, peers, webseed }),
            web_sources: hosts.iter().map(|(h, n)| (h.to_string(), *n)).collect(),
            ..Default::default()
        }
    }

    #[test]
    fn percentiles_use_the_nearest_rank() {
        assert_eq!(percentile(&[], 50.0), None);
        assert_eq!(percentile(&[50.0, 10.0, 30.0, 20.0, 40.0], 50.0), Some(30.0));
        let ten: Vec<f64> = (1..=10).map(f64::from).collect();
        assert_eq!((percentile(&ten, 95.0), percentile(&ten, 0.0)), (Some(10.0), Some(1.0)));
    }

    #[test]
    fn peer_offload_leaves_out_cache_hits() {
        let rows = [
            PlayEventRow { ttfa_ms: Some(400.0), ..row(0, 750, 250, &[]) },
            PlayEventRow { ttfa_ms: Some(20.0), ..row(1000, 0, 0, &[]) },
            PlayEventRow { ttfa_ms: Some(1800.0), rebuffers: 2, ..row(0, 0, 1000, &[]) },
        ];
        let s = summarize_play_events(&rows);
        assert_eq!((s.peer_offload_pct, s.cache_hit_rate), (Some(37.5), Some(1.0 / 3.0)));
        assert_eq!((s.ttfa_p50, s.rebuffer_count), (Some(400.0), 2));
        assert_eq!(summarize_play_events(&[]).cache_hit_rate, None);
    }

    #[test]
    fn splits_web_bytes_by_host_largest_first() {
        let rows =
            [row(0, 250, 500, &[("https://a", 200), ("https://b", 300)]), row(150, 0, 0, &[])];
        let out = summarize_sources(&rows);
        let web = |h: &str| SourceKind::Web(Some(h.into()));
        let got: Vec<_> = out.iter().map(|s| (s.source.clone(), s.bytes)).collect();
        let want = [
            (web("https://b"), 300),
            (SourceKind::Peers, 250),
            (web("https://a"), 200),
            (SourceKind::Cache, 150),
        ];
        assert_eq!(got, want);
        assert!((out.iter().map(|s| s.pct).sum::<f64>() - 100.0).abs() < 1e-9);
    }

    #[test]
    fn keeps_web_bytes_without_a_host_as_one_row() {
        let out = summarize_sources(&[row(0, 0, 100, &[]), row(0, 0, 100, &[("https://a", 60)])]);
        assert_eq!((&out[0].source, out[0].bytes, out[0].pct), (&SourceKind::Web(None), 140, 70.0));
        assert!(summarize_sources(&[PlayEventRow::default()]).is_empty());
    }

    #[test]
    fn a_backed_up_song_counts_as_available() {
        let rows = [("a", 0), ("b", 0), ("c", 2), ("d", 0)];
        assert_eq!(availability_pct(&rows, &HashSet::from(["a"])), Some(50.0));
        assert_eq!(availability_pct(&[], &HashSet::new()), None);
    }
}
