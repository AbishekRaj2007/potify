//! Listener settings. Stored values are untrusted input: unknown keys are dropped and bad values fall back
//! to the defaults.

use serde::Serialize;
use serde_json::Value;

use crate::crossfade::MAX_CROSSFADE_S;

const MB: u64 = 1024 * 1024;
const GB: u64 = 1024 * MB;

pub const MIN_CACHE_BYTES: u64 = 100 * MB;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum EvictionPolicy {
    Lru,
    #[default]
    Scored,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    /// Total local cache cap in bytes (at least 100 MB).
    pub max_cache_bytes: u64,
    /// Size of the donated pool in bytes. 0 means not donating.
    pub donate_bytes: u64,
    /// "Help the network": serve chunks to other peers.
    pub help_network: bool,
    pub monthly_upload_cap_bytes: u64,
    pub max_upload_bytes_per_sec: u64,
    pub eviction_policy: EvictionPolicy,
    /// Warm up the song this person usually plays next, learned on this device from their own plays.
    pub predictive_prefetch: bool,
    /// Turn loud songs down to a common level.
    pub normalize_volume: bool,
    /// Seconds the next song overlaps the end of the current one (0 is off).
    #[serde(rename = "crossfadeS")]
    pub crossfade_s: u64,
    /// Load the next song shortly before this one ends, so it starts with no gap.
    pub gapless: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            max_cache_bytes: 500 * MB,
            donate_bytes: 0,
            help_network: true,
            monthly_upload_cap_bytes: 5 * GB,
            max_upload_bytes_per_sec: MB,
            eviction_policy: EvictionPolicy::Scored,
            predictive_prefetch: true,
            normalize_volume: true,
            crossfade_s: 0,
            gapless: true,
        }
    }
}

impl Settings {
    pub fn parse(raw: &Value) -> Self {
        let d = Self::default();
        let num = |key: &str, fallback: u64, min: u64, max: u64| match raw[key].as_f64() {
            Some(v) => (v.floor().max(0.0) as u64).clamp(min, max),
            None => fallback.min(max),
        };
        let flag = |key: &str, fallback: bool| raw[key].as_bool().unwrap_or(fallback);
        let max_cache_bytes = num("maxCacheBytes", d.max_cache_bytes, MIN_CACHE_BYTES, 100 * GB);
        Self {
            max_cache_bytes,
            // The donated pool lives inside the total cap, so it can never exceed it.
            donate_bytes: num("donateBytes", d.donate_bytes, 0, max_cache_bytes),
            help_network: flag("helpNetwork", d.help_network),
            monthly_upload_cap_bytes: num(
                "monthlyUploadCapBytes",
                d.monthly_upload_cap_bytes,
                0,
                1024 * GB,
            ),
            max_upload_bytes_per_sec: num(
                "maxUploadBytesPerSec",
                d.max_upload_bytes_per_sec,
                16 * 1024,
                1024 * MB,
            ),
            eviction_policy: match raw["evictionPolicy"].as_str() {
                Some("lru") => EvictionPolicy::Lru,
                Some("scored") => EvictionPolicy::Scored,
                _ => d.eviction_policy,
            },
            predictive_prefetch: flag("predictivePrefetch", d.predictive_prefetch),
            normalize_volume: flag("normalizeVolume", d.normalize_volume),
            crossfade_s: num("crossfadeS", d.crossfade_s, 0, MAX_CROSSFADE_S as u64),
            gapless: flag("gapless", d.gapless),
        }
    }
}

/// The smaller of the listener's cap and half the platform's quota. Without a quota, the listener's value
/// is trusted.
pub fn effective_cap(user_cap: u64, quota_bytes: Option<u64>) -> u64 {
    match quota_bytes {
        Some(q) if q > 0 => user_cap.min(q / 2),
        _ => user_cap,
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn falls_back_to_defaults_for_junk_and_clamps_the_minimum_cap() {
        for junk in [Value::Null, json!([]), json!("x"), json!({})] {
            assert_eq!(Settings::parse(&junk), Settings::default());
        }
        assert_eq!(Settings::parse(&json!({"maxCacheBytes": 5})).max_cache_bytes, MIN_CACHE_BYTES);
        let s = Settings::parse(&json!({"helpNetwork": "yes", "evictionPolicy": "weird"}));
        assert!(s.help_network && s.eviction_policy == EvictionPolicy::Scored);
    }

    #[test]
    fn keeps_boolean_choices_and_ignores_other_types() {
        let s = Settings::parse(
            &json!({"predictivePrefetch": false, "normalizeVolume": false, "gapless": false}),
        );
        assert!(!s.predictive_prefetch && !s.normalize_volume && !s.gapless);
        let s = Settings::parse(
            &json!({"predictivePrefetch": "no", "normalizeVolume": 1, "gapless": "yes"}),
        );
        assert!(s.predictive_prefetch && s.normalize_volume && s.gapless);
    }

    #[test]
    fn keeps_crossfade_within_0_to_12_whole_seconds() {
        let fade = |v: Value| Settings::parse(&json!({"crossfadeS": v})).crossfade_s;
        assert_eq!(
            [fade(json!(5.7)), fade(json!(99)), fade(json!(-3)), fade(json!("long"))],
            [5, 12, 0, 0]
        );
    }

    #[test]
    fn donated_pool_never_exceeds_the_total_cap() {
        let s = Settings::parse(
            &json!({"maxCacheBytes": 200 * MB, "donateBytes": 1_000_000_000_000u64}),
        );
        assert_eq!(s.donate_bytes, s.max_cache_bytes);
    }

    #[test]
    fn a_saved_copy_reads_back_the_same() {
        let s = Settings { crossfade_s: 4, donate_bytes: 7 * MB, ..Settings::default() };
        assert_eq!(Settings::parse(&serde_json::to_value(&s).unwrap()), s);
    }

    #[test]
    fn effective_cap_is_at_most_half_the_quota() {
        assert_eq!(effective_cap(500, Some(600)), 300);
        assert_eq!(effective_cap(500, Some(5000)), 500);
        assert_eq!(effective_cap(500, None), 500);
    }
}
