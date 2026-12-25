//! Fetching songs: which source to try, how to race them, and how to verify what arrives.

mod http_transport;
mod next_source;
mod source_race;
mod source_score;
mod source_stats_clean;
mod track_fetcher;
mod types;

pub use http_transport::{HttpTransport, HttpTransportOptions};
pub use next_source::next_web_source;
pub use source_race::{ProbeOutcome, RaceOptions, race_sources};
pub use source_score::{
    BASE_COOLDOWN_MS, EWMA_ALPHA, FAILURE_PENALTY_MS, MAX_COOLDOWN_MS, MemoryStatsStore,
    ScoreOptions, SourceStats, SourceStatsMap, SourceStatsStore, UNKNOWN_LATENCY_MS, cooldown_ms,
    in_cooldown, rank_sources, record_failure, record_success, score_source, source_key,
};
pub use source_stats_clean::{MAX_STATS_HOSTS, clean_stats, trim_stats};
pub use track_fetcher::{FetchHandle, FetchOptions, TrackFetcher, TrackFetcherDeps};
pub use types::{
    CacheOutcome, CachedTrack, FetchReport, Result, SessionOptions, StoreOutcome, TrackCache,
    TrackSession, Transport, TransportKind,
};
