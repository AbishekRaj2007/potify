use std::{
    collections::HashSet,
    sync::{Arc, Mutex},
    time::Duration,
};

use tokio::{sync::watch, time::timeout};
use tokio_util::sync::CancellationToken;

use super::types::{
    CacheOutcome, CachedTrack, FetchReport, Result, SessionOptions, StoreOutcome, TrackCache,
    TrackSession, Transport, TransportKind,
};
use crate::{
    cache::{Clock, system_clock},
    error::SwarmplayError,
    hash::sha256_hex,
    peer_locality::add_bytes_by_path,
    types::{BytesBySource, CatalogTrack, Pool, TrackStatus, add_bytes_by_host},
};

pub struct TrackFetcherDeps {
    pub cache: Arc<dyn TrackCache>,
    pub swarm: Option<Arc<dyn Transport>>,
    /// Peers found without BitTorrent trackers, for networks that block them. Tried before the swarm when
    /// the song has no web seed, or when `prefer_rtc` says torrents are blocked here.
    pub rtc: Option<Arc<dyn Transport>>,
    pub prefer_rtc: Arc<dyn Fn() -> bool + Send + Sync>,
    pub http: Option<Arc<dyn Transport>>,
    /// The channel's blocklist, by SHA-256.
    pub is_blocked: Arc<dyn Fn(&str) -> bool + Send + Sync>,
    pub on_report: Arc<dyn Fn(&FetchReport) + Send + Sync>,
    pub clock: Clock,
    /// How long the swarm may take to become playable before falling back to HTTP.
    pub swarm_ready_timeout: Duration,
    /// Longest time to finish a download in the background.
    pub complete_timeout: Duration,
}

impl TrackFetcherDeps {
    pub fn new(cache: Arc<dyn TrackCache>) -> Self {
        Self {
            cache,
            swarm: None,
            rtc: None,
            prefer_rtc: Arc::new(|| false),
            http: None,
            is_blocked: Arc::new(|_| false),
            on_report: Arc::new(|_| {}),
            clock: system_clock(),
            swarm_ready_timeout: Duration::from_secs(6),
            complete_timeout: Duration::from_secs(5 * 60),
        }
    }
}

#[derive(Debug, Clone)]
pub struct FetchOptions {
    pub cancel: CancellationToken,
    /// Where to cache the verified file: `Pinned` for "save offline", otherwise `Hot`.
    pub pool: Pool,
}

impl Default for FetchOptions {
    fn default() -> Self {
        Self { cancel: CancellationToken::new(), pool: Pool::Hot }
    }
}

/// When the song was asked for, and when it was first heard.
#[derive(Debug, Clone, Copy)]
struct Timing {
    started: i64,
    first_audio: Option<i64>,
}

/// A song that can be played now. The download, check and caching go on in the background.
pub struct FetchHandle {
    pub src: String,
    pub transport: TransportKind,
    clock: Clock,
    timing: Arc<Mutex<Timing>>,
    report: watch::Receiver<Option<Result<FetchReport>>>,
    cancel: CancellationToken,
    /// Keeps `src` valid while the song plays.
    _cached: Option<CachedTrack>,
}

impl std::fmt::Debug for FetchHandle {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("FetchHandle")
            .field("src", &self.src)
            .field("transport", &self.transport)
            .finish_non_exhaustive()
    }
}

impl FetchHandle {
    /// Call when the song starts producing sound. Only the first call counts.
    pub fn mark_first_audio(&self) {
        let now = (self.clock)();
        lock(&self.timing).first_audio.get_or_insert(now);
    }

    /// Call when a song that was fetched ahead of time is really asked for. The time to first audio then
    /// counts from now, so waiting for the previous song to end is not reported as delay.
    pub fn mark_requested(&self) {
        let now = (self.clock)();
        let mut t = lock(&self.timing);
        if t.first_audio.is_none() {
            t.started = now;
        }
    }

    /// Waits until the whole file was downloaded, verified and offered to the cache.
    pub async fn done(&self) -> Result<FetchReport> {
        let mut rx = self.report.clone();
        match rx.wait_for(Option::is_some).await {
            Ok(r) => r.clone().unwrap_or(Err(SwarmplayError::Aborted)),
            Err(_) => Err(SwarmplayError::Aborted),
        }
    }

    /// Stop everything (the song was skipped, or the app is closing).
    pub fn cancel(&self) {
        self.cancel.cancel();
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Give `work` a time limit, and stop early if the fetch is cancelled.
async fn limited<T>(
    work: impl Future<Output = Result<T>>,
    limit: Duration,
    what: &'static str,
    cancel: &CancellationToken,
) -> Result<T> {
    tokio::select! {
        biased;
        () = cancel.cancelled() => Err(SwarmplayError::Aborted),
        r = timeout(limit, work) => {
            r.unwrap_or(Err(SwarmplayError::Timeout { what, ms: limit.as_millis() as u64 }))
        }
    }
}

/// Fetch order for any song: cache, then peers, then web seed.
///
/// The swarm mixes peers and the web seed inside one session. Plain HTTP is the last resort when the swarm
/// cannot start. Everything platform-specific is injected, so this also runs in tests and the seeder.
/// Clones share the same dependencies.
#[derive(Clone)]
pub struct TrackFetcher {
    deps: Arc<TrackFetcherDeps>,
}

impl TrackFetcher {
    pub fn new(deps: TrackFetcherDeps) -> Self {
        Self { deps: Arc::new(deps) }
    }

    /// Start fetching. Returns as soon as something can be played; [`FetchHandle::done`] settles later,
    /// once the full file is verified and cached.
    pub async fn fetch(&self, track: &CatalogTrack, opts: FetchOptions) -> Result<FetchHandle> {
        let deps = &self.deps;
        // Moderation: never fetch a banned hash, whatever a stale catalog row says.
        if track.status == TrackStatus::Blocked || (deps.is_blocked)(&track.sha256) {
            return Err(SwarmplayError::Blocked { sha256: track.sha256.clone() });
        }
        if opts.cancel.is_cancelled() {
            return Err(SwarmplayError::Aborted);
        }
        let cancel = opts.cancel.child_token();
        let timing = Arc::new(Mutex::new(Timing { started: (deps.clock)(), first_audio: None }));
        let (tx, report) = watch::channel(None);
        let mut handle = FetchHandle {
            src: String::new(),
            transport: TransportKind::Cache,
            clock: deps.clock.clone(),
            timing: timing.clone(),
            report,
            cancel: cancel.clone(),
            _cached: None,
        };

        if let Some(cached) = deps.cache.open(&track.infohash).await? {
            let report = FetchReport {
                track_id: track.id.clone(),
                infohash: track.infohash.clone(),
                source_mix: BytesBySource { cache: cached.size_bytes, ..Default::default() },
                web_sources: Default::default(),
                peer_paths: Default::default(),
                ttfa_ms: ((deps.clock)() - lock(&timing).started).max(0),
                cached: CacheOutcome::Already,
                integrity_retries: 0,
                transport: TransportKind::Cache,
            };
            (deps.on_report)(&report);
            tx.send_replace(Some(Ok(report)));
            handle.src = cached.src.clone();
            handle._cached = Some(cached);
            return Ok(handle);
        }

        let (session, kind) = self.open_session(track, &cancel).await?;
        handle.src = session.src();
        handle.transport = kind;
        let job = Finish {
            deps: deps.clone(),
            track: track.clone(),
            cancel,
            timing,
            ready_at: (deps.clock)(),
            pool: opts.pool,
        };
        tokio::spawn(async move {
            tx.send_replace(Some(job.run(session, kind).await));
        });
        Ok(handle)
    }

    /// Warm up the next song in the queue. Does nothing if it is already cached or blocked.
    pub async fn prefetch(&self, track: &CatalogTrack, cancel: CancellationToken) -> Result<()> {
        if (self.deps.is_blocked)(&track.sha256)
            || self.deps.cache.open(&track.infohash).await?.is_some()
        {
            return Ok(());
        }
        match &self.deps.swarm {
            Some(s) => s.prefetch(track, SessionOptions { cancel, ..Default::default() }).await,
            None => Ok(()),
        }
    }

    /// Open the first transport that becomes playable: peers, then the swarm, then plain HTTP.
    async fn open_session(
        &self,
        track: &CatalogTrack,
        cancel: &CancellationToken,
    ) -> Result<(Arc<dyn TrackSession>, TransportKind)> {
        let deps = &self.deps;
        let has_web_source = !track.web_seed_urls().is_empty();
        let use_rtc = !has_web_source || (deps.prefer_rtc)();
        let peers = [
            (deps.rtc.as_ref().filter(|_| use_rtc), TransportKind::Rtc),
            (deps.swarm.as_ref(), TransportKind::Swarm),
        ];
        for (transport, kind) in peers {
            let Some(transport) = transport else { continue };
            match start(transport, track, cancel, deps.swarm_ready_timeout, "Peer connection").await
            {
                Ok(session) => return Ok((session, kind)),
                Err(_) if cancel.is_cancelled() => return Err(SwarmplayError::Aborted),
                // No peer answered. Carry on: the report's `transport` shows what was used in the end.
                Err(_) => {}
            }
        }
        match &deps.http {
            Some(http) if has_web_source => {
                let limit = deps.swarm_ready_timeout * 2;
                let session = start(http, track, cancel, limit, "Download").await?;
                Ok((session, TransportKind::Http))
            }
            _ => Err(SwarmplayError::Unavailable),
        }
    }
}

/// Open a session and wait until it can play. On failure the session is dropped, which stops its work.
async fn start(
    transport: &Arc<dyn Transport>,
    track: &CatalogTrack,
    cancel: &CancellationToken,
    limit: Duration,
    what: &'static str,
) -> Result<Arc<dyn TrackSession>> {
    let opts = SessionOptions { cancel: cancel.clone(), ..Default::default() };
    let work = async {
        let session = transport.open(track, opts).await?;
        session.ready().await?;
        Ok(session)
    };
    limited(work, limit, what, cancel).await
}

/// The background half of a fetch: download, verify, cache, report.
struct Finish {
    deps: Arc<TrackFetcherDeps>,
    track: CatalogTrack,
    cancel: CancellationToken,
    timing: Arc<Mutex<Timing>>,
    ready_at: i64,
    pool: Pool,
}

impl Finish {
    async fn run(
        self,
        mut session: Arc<dyn TrackSession>,
        mut transport: TransportKind,
    ) -> Result<FetchReport> {
        let sources = self.track.web_seed_urls();
        let max_retries = sources.len().max(1);
        let mut bad_sources: HashSet<String> = HashSet::new();
        let mut retries = 0;
        let mut mix = BytesBySource::default();
        let mut web_sources = Default::default();
        let mut peer_paths = Default::default();
        loop {
            let limit = self.deps.complete_timeout;
            let data = limited(session.completed(), limit, "Download", &self.cancel).await?;
            let b = session.bytes();
            mix.cache += b.cache;
            mix.peers += b.peers;
            mix.webseed += b.webseed;
            add_bytes_by_host(&mut web_sources, &session.web_bytes());
            add_bytes_by_path(&mut peer_paths, &session.peer_path_bytes());

            let actual = sha256_hex(&data);
            if actual == self.track.sha256 {
                let stored = self.deps.cache.store(&self.track, &data, self.pool).await?;
                let t = *lock(&self.timing);
                let report = FetchReport {
                    track_id: self.track.id.clone(),
                    infohash: self.track.infohash.clone(),
                    source_mix: mix,
                    web_sources,
                    peer_paths,
                    ttfa_ms: (t.first_audio.unwrap_or(self.ready_at) - t.started).max(0),
                    cached: match stored {
                        StoreOutcome::Cached => CacheOutcome::Cached,
                        StoreOutcome::Skipped => CacheOutcome::Skipped,
                    },
                    integrity_retries: retries,
                    transport,
                };
                (self.deps.on_report)(&report);
                return Ok(report);
            }

            // The bytes do not match the signed catalog. Try again over HTTP without the sources that served
            // bad bytes, so each mirror gets one chance. Nothing unverified is ever cached.
            bad_sources.extend(session.origin());
            let left = sources.iter().any(|u| !bad_sources.contains(u));
            let http = self.deps.http.as_ref().filter(|_| left && retries < max_retries);
            let Some(http) = http else {
                return Err(SwarmplayError::Integrity {
                    expected: self.track.sha256.clone(),
                    actual,
                });
            };
            retries += 1;
            transport = TransportKind::Http;
            let opts = SessionOptions { cancel: self.cancel.clone(), exclude: bad_sources.clone() };
            session = http.open(&self.track, opts).await?;
        }
    }
}
