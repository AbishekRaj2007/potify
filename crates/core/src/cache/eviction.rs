use std::collections::HashSet;

use super::scoring::{ScoreConfig, eviction_score};
use crate::{
    settings::EvictionPolicy,
    types::{LocalTrack, Pool},
};

pub struct EvictionRequest<'a> {
    pub tracks: &'a [&'a LocalTrack],
    /// Songs that must not be evicted: playing now or queued next.
    pub protected: &'a HashSet<String>,
    /// Pools that may be evicted from, for example only `Donated` for a donation.
    pub evictable_pools: &'a [Pool],
    /// Evict until at least this many bytes are free.
    pub bytes_needed: u64,
    pub policy: EvictionPolicy,
    pub now: i64,
    pub config: ScoreConfig,
}

/// Pure eviction choice: infohashes in the order to evict them. It never picks a pinned track (even if
/// `Pinned` is passed by mistake) or a protected one. It returns as many as there are; the caller checks
/// whether that freed enough.
pub fn choose_evictions(req: &EvictionRequest) -> Vec<String> {
    let max_play = req.tracks.iter().map(|t| t.play_count).max().unwrap_or(0);
    let score = |t: &LocalTrack| match req.policy {
        EvictionPolicy::Lru => t.last_played_at as f64,
        EvictionPolicy::Scored => eviction_score(t, req.now, max_play, &req.config),
    };
    let mut candidates: Vec<(f64, &LocalTrack)> = req
        .tracks
        .iter()
        .filter(|t| {
            t.pool != Pool::Pinned
                && req.evictable_pools.contains(&t.pool)
                && !req.protected.contains(&t.infohash)
        })
        .map(|t| (score(t), *t))
        .collect();
    candidates.sort_by(|(score_a, a), (score_b, b)| {
        // Incomplete downloads are the cheapest to throw away. Then donated before hot: the listener's own
        // music wins. The infohash makes the order total.
        (a.complete.cmp(&b.complete))
            .then((a.pool != Pool::Donated).cmp(&(b.pool != Pool::Donated)))
            .then(score_a.total_cmp(score_b))
            .then_with(|| a.infohash.cmp(&b.infohash))
    });

    let mut freed = 0;
    let mut out = Vec::new();
    for (_, t) in candidates {
        if freed >= req.bytes_needed {
            break;
        }
        freed += t.size_bytes;
        out.push(t.infohash.clone());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY: i64 = 86_400_000;
    const NOW: i64 = 100 * DAY;

    fn t(id: &str) -> LocalTrack {
        LocalTrack {
            infohash: id.into(),
            size_bytes: 10,
            complete: true,
            pool: Pool::Hot,
            last_played_at: NOW,
            play_count: 1,
            added_at: 0,
            seeder_count_hint: None,
        }
    }

    fn score(t: &LocalTrack) -> f64 {
        eviction_score(t, NOW, 10, &ScoreConfig::default())
    }

    fn choose(
        tracks: &[LocalTrack],
        protected: &[&str],
        bytes: u64,
        policy: EvictionPolicy,
    ) -> Vec<String> {
        choose_evictions(&EvictionRequest {
            tracks: &tracks.iter().collect::<Vec<_>>(),
            protected: &protected.iter().map(|s| s.to_string()).collect(),
            evictable_pools: &[Pool::Pinned, Pool::Hot, Pool::Donated],
            bytes_needed: bytes,
            policy,
            now: NOW,
            config: ScoreConfig::default(),
        })
    }

    #[test]
    fn rare_tracks_outrank_common_ones() {
        let rare = LocalTrack { seeder_count_hint: Some(0), ..t("a") };
        let common = LocalTrack { seeder_count_hint: Some(50), ..t("b") };
        assert!(score(&rare) > score(&common));
    }

    #[test]
    fn recent_beats_stale_and_frequent_beats_rarely_played() {
        assert!(score(&t("a")) > score(&LocalTrack { last_played_at: NOW - 30 * DAY, ..t("b") }));
        let played = |n| LocalTrack { play_count: n, ..t("a") };
        assert!(score(&played(9)) > score(&played(0)));
    }

    #[test]
    fn evicts_the_lowest_score_first_and_skips_pinned_and_protected() {
        let old = |id, seeders| LocalTrack {
            last_played_at: NOW - 60 * DAY,
            seeder_count_hint: Some(seeders),
            play_count: 0,
            ..t(id)
        };
        let tracks = [
            old("old-common", 40),
            old("old-rare", 0),
            LocalTrack { pool: Pool::Pinned, last_played_at: 0, ..t("pinned") },
            LocalTrack { last_played_at: 0, ..t("playing") },
        ];
        let out = choose(&tracks, &["playing"], 15, EvictionPolicy::Scored);
        assert_eq!(out, ["old-common", "old-rare"]);
        assert!(choose(&tracks, &[], 0, EvictionPolicy::Scored).is_empty());
    }

    #[test]
    fn drops_incomplete_and_donated_tracks_before_complete_hot_ones() {
        let tracks = [
            t("hot"),
            LocalTrack { complete: false, ..t("partial") },
            LocalTrack { pool: Pool::Donated, ..t("donated") },
        ];
        assert_eq!(choose(&tracks, &[], 25, EvictionPolicy::Lru), ["partial", "donated", "hot"]);
    }
}
