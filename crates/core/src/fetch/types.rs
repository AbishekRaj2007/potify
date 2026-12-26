//! The shapes `TrackFetcher` works with: transports, sessions, the cache it fills, and its reports.

use std::{collections::HashSet, sync::Arc};

use async_trait::async_trait;
use bytes::Bytes;
use serde::Serialize;
use tokio_util::sync::CancellationToken;

use crate::{
    error::SwarmplayError,
    peer_locality::BytesByPath,
    types::{BytesByHost, BytesBySource, CatalogTrack, Pool},
};

pub type Result<T> = std::result::Result<T, SwarmplayError>;

/// Something a player can play now, plus a way to get the whole file later. Dropping it stops the work.
#[async_trait]
pub trait TrackSession: Send + Sync {
    /// Address to play from. It is final once [`ready`](Self::ready) returns.
    fn src(&self) -> String;
    /// Waits until there is enough to start playing.
    async fn ready(&self) -> Result<()>;
    /// Waits for the whole file. The bytes are not verified yet.
    async fn completed(&self) -> Result<Bytes>;
    /// Bytes received so far, by source.
    fn bytes(&self) -> BytesBySource;
    /// Web-seed bytes by host, when the transport can tell.
    fn web_bytes(&self) -> BytesByHost {
        BytesByHost::new()
    }
    /// Peer bytes by connection path, when the transport measures it.
    fn peer_path_bytes(&self) -> BytesByPath {
        BytesByPath::new()
    }
    /// Which web source served the whole file, if one did. It lets a bad mirror be skipped.
    fn origin(&self) -> Option<String> {
        None
    }
}

#[derive(Debug, Clone, Default)]
pub struct SessionOptions {
    pub cancel: CancellationToken,
    /// Web sources not to use, because they served bytes that failed verification.
    pub exclude: HashSet<String>,
}

#[async_trait]
pub trait Transport: Send + Sync {
    async fn open(
        &self,
        track: &CatalogTrack,
        opts: SessionOptions,
    ) -> Result<Arc<dyn TrackSession>>;
    /// Warm up the first pieces of the song that is queued next. Best effort.
    async fn prefetch(&self, _track: &CatalogTrack, _opts: SessionOptions) -> Result<()> {
        Ok(())
    }
}

/// A song read from the cache. Keep it while playing; dropping it releases the file.
pub struct CachedTrack {
    pub src: String,
    pub size_bytes: u64,
    /// Whatever keeps `src` valid, such as a temporary file or a local server.
    pub guard: Option<Box<dyn Send + Sync>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StoreOutcome {
    Cached,
    /// It did not fit: the song still plays, but is not kept.
    Skipped,
}

/// Cache edge. `store` must go through `CacheManager` (`CLAUDE.md` rule 4).
#[async_trait]
pub trait TrackCache: Send + Sync {
    async fn open(&self, infohash: &str) -> Result<Option<CachedTrack>>;
    async fn store(&self, track: &CatalogTrack, data: &Bytes, pool: Pool) -> Result<StoreOutcome>;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TransportKind {
    Cache,
    Rtc,
    Swarm,
    Http,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CacheOutcome {
    Cached,
    Skipped,
    Already,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchReport {
    pub track_id: String,
    pub infohash: String,
    pub source_mix: BytesBySource,
    /// The web-seed part by host. It may add up to less if a host is unknown.
    pub web_sources: BytesByHost,
    /// The peer part by connection path. It may add up to less if a path was not measured.
    pub peer_paths: BytesByPath,
    /// From the request to the first audible output, or to "ready" if that was never reported.
    pub ttfa_ms: i64,
    pub cached: CacheOutcome,
    /// How many times bad bytes made us fetch the file again.
    pub integrity_retries: usize,
    pub transport: TransportKind,
}
