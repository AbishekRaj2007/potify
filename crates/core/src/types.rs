//! Shared domain types. Terms follow `CLAUDE.md` (infohash, sha256, pools, replica).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::js;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Pool {
    /// Saved offline by the listener: never evicted automatically.
    Pinned,
    /// Recently played.
    Hot,
    /// Assigned by the network, inside its own budget.
    Donated,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TrackStatus {
    Pending,
    Active,
    Blocked,
}

/// A file is shared exactly as the publisher added it when every browser can play it (AAC, MP3, FLAC).
/// Anything else is converted to FLAC, which is lossless, so quality is never reduced.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AudioFormat {
    Opus,
    Aac,
    Mp3,
    Flac,
}

/// A catalog entry, as listed in a verified channel manifest.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogTrack {
    pub id: String,
    pub title: String,
    pub artist: String,
    #[serde(default)]
    pub album: Option<String>,
    #[serde(serialize_with = "js::ser_number")]
    pub duration_s: f64,
    /// Swarm identity (BitTorrent v1 infohash, 40 hex characters).
    pub infohash: String,
    /// SHA-256 of the whole file: dedupe, ban list and verification after download.
    pub sha256: String,
    pub size_bytes: u64,
    pub format: AudioFormat,
    #[serde(serialize_with = "js::ser_number")]
    pub bitrate_kbps: f64,
    pub license: String,
    #[serde(default)]
    pub license_url: Option<String>,
    #[serde(default)]
    pub source_url: Option<String>,
    #[serde(default)]
    pub cover_url: Option<String>,
    /// HTTP(S) address of the file (the BEP-19 web seed).
    #[serde(default)]
    pub web_seed_url: Option<String>,
    /// More addresses serving the same bytes. Never trusted: every download is checked against `sha256`.
    ///
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub mirrors: Vec<String>,
    /// Address of the `.torrent` file, so a first peer can start without other peers.
    #[serde(default)]
    pub torrent_url: Option<String>,
    /// Integrated loudness in LUFS from the signed catalog. `None` means it was not measured.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        serialize_with = "js::ser_opt_number"
    )]
    pub loudness_lufs: Option<f64>,
    #[serde(default)]
    pub uploader_id: Option<String>,
    pub status: TrackStatus,
    #[serde(default)]
    pub play_count: u64,
}

/// One row of the local cache index.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalTrack {
    pub infohash: String,
    pub size_bytes: u64,
    pub complete: bool,
    pub pool: Pool,
    pub last_played_at: i64,
    pub play_count: u64,
    pub added_at: i64,
    /// Last known swarm size, used for the rarity term of the eviction score.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seeder_count_hint: Option<u64>,
}

/// How many bytes came from each source.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct BytesBySource {
    pub cache: u64,
    pub peers: u64,
    pub webseed: u64,
}

/// Web-seed bytes split by host origin (primary and mirrors), for the "played from" stats.
pub type BytesByHost = BTreeMap<String, u64>;

/// Add `add` into `into`.
pub fn add_bytes_by_host(into: &mut BytesByHost, add: &BytesByHost) {
    for (host, n) in add {
        *into.entry(host.clone()).or_default() += n;
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PresenceState {
    Offline,
    Idle,
    Playing,
    Seeding,
}

pub const HEARTBEAT_INTERVAL_MS: i64 = 30_000;
pub const OFFLINE_AFTER_MS: i64 = 90_000;
pub const MIN_COUNTED_PLAY_MS: f64 = 30_000.0;
pub const MAX_UPLOAD_BYTES: u64 = 30 * 1024 * 1024;
pub const INCOMPLETE_PURGE_MS: i64 = 24 * 60 * 60 * 1000;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_track_reads_the_same_json_the_typescript_app_writes() {
        let json = r#"{"id":"a","title":"T","artist":"A","album":null,"durationS":10,"infohash":"a",
            "sha256":"b","sizeBytes":5,"format":"aac","bitrateKbps":128,"license":"CC0","status":"active"}"#;
        let t: CatalogTrack = serde_json::from_str(json).unwrap();
        assert_eq!((t.format, t.status), (AudioFormat::Aac, TrackStatus::Active));
        assert!(t.mirrors.is_empty() && t.web_seed_url.is_none());
        let out = serde_json::to_value(&t).unwrap();
        assert!(out.get("mirrors").is_none(), "no empty mirror list is written");
        assert!(out.get("loudnessLufs").is_none());
        assert_eq!(out["durationS"].to_string(), "10", "whole numbers have no decimals");
    }

    #[test]
    fn bytes_by_host_add_up() {
        let mut a = BytesByHost::from([("https://a".into(), 5)]);
        add_bytes_by_host(
            &mut a,
            &BytesByHost::from([("https://a".into(), 1), ("https://b".into(), 10)]),
        );
        assert_eq!(a, BytesByHost::from([("https://a".into(), 6), ("https://b".into(), 10)]));
    }
}
