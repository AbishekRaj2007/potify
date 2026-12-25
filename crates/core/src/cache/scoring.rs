use crate::types::LocalTrack;

/// Weights from `plan.md` section 5. They live in a struct so the simulator can sweep them.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ScoreConfig {
    pub half_life_ms: f64,
    pub w_recency: f64,
    pub w_freq: f64,
    pub w_rarity: f64,
}

impl Default for ScoreConfig {
    fn default() -> Self {
        Self {
            half_life_ms: 7.0 * 24.0 * 60.0 * 60.0 * 1000.0,
            w_recency: 0.5,
            w_freq: 0.3,
            w_rarity: 0.2,
        }
    }
}

/// Eviction score: the lowest score is evicted first.
///
/// ```text
/// recency = exp(-(now - lastPlayedAt) / HALF_LIFE)
/// freq    = log(1 + playCount) / log(1 + maxPlayCount)
/// rarity  = 1 / (1 + seederCountHint)   (rare tracks are worth keeping)
/// ```
pub fn eviction_score(t: &LocalTrack, now: i64, max_play_count: u64, cfg: &ScoreConfig) -> f64 {
    let age = (now - t.last_played_at).max(0) as f64;
    let recency = libm::exp(-age / cfg.half_life_ms);
    let freq = if max_play_count > 0 {
        libm::log1p(t.play_count as f64) / libm::log1p(max_play_count as f64)
    } else {
        0.0
    };
    let rarity = 1.0 / (1.0 + t.seeder_count_hint.unwrap_or(0) as f64);
    cfg.w_recency * recency + cfg.w_freq * freq + cfg.w_rarity * rarity
}
