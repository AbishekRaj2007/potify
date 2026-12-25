use std::{
    sync::{Arc, Mutex, MutexGuard},
    time::Duration,
};

use async_trait::async_trait;
use bytes::{Bytes, BytesMut};
use futures_util::StreamExt;
use tokio::{
    sync::watch,
    time::{Instant, timeout},
};
use tokio_util::sync::{CancellationToken, DropGuard};

use super::{
    source_race::{ProbeOutcome, RaceOptions, race_sources},
    source_score::{
        ScoreOptions, SourceStatsStore, rank_sources, record_failure, record_success, source_key,
    },
    types::{Result, SessionOptions, TrackSession, Transport},
};
use crate::{
    cache::{Clock, system_clock},
    error::SwarmplayError,
    http::{HttpClient, HttpRequest},
    types::{BytesByHost, BytesBySource, CatalogTrack},
};

#[derive(Clone)]
pub struct HttpTransportOptions {
    /// How long one source may take to answer the HEAD probe before it counts as failed.
    pub probe_timeout: Duration,
    /// Start a backup probe if the best source has not answered after this long.
    pub hedge: Duration,
    /// This device's record of each host. Without one, sources keep the publisher's order.
    pub stats: Option<Arc<dyn SourceStatsStore>>,
    pub clock: Clock,
}

impl Default for HttpTransportOptions {
    fn default() -> Self {
        Self {
            probe_timeout: Duration::from_millis(4000),
            hedge: Duration::from_millis(300),
            stats: None,
            clock: system_clock(),
        }
    }
}

/// Plain HTTP from the web seed, and the last resort when no peer can serve a song.
///
/// A song may have several sources. They are ranked by this device's health record and raced with hedging.
/// The first to answer a HEAD becomes the address the player streams from. In parallel the whole file is
/// downloaded once, so it can be verified and cached; if that breaks, the next source is tried.
///
/// Why HEAD first: the player needs one address, and a cheap probe shows which source is up without a
/// second full download.
pub struct HttpTransport {
    client: Arc<dyn HttpClient>,
    opts: HttpTransportOptions,
}

impl HttpTransport {
    pub fn new(client: Arc<dyn HttpClient>, opts: HttpTransportOptions) -> Self {
        Self { client, opts }
    }
}

#[async_trait]
impl Transport for HttpTransport {
    async fn open(&self, track: &CatalogTrack, o: SessionOptions) -> Result<Arc<dyn TrackSession>> {
        let mut urls = track.web_seed_urls();
        urls.retain(|u| !o.exclude.contains(u));
        if let Some(stats) = &self.opts.stats {
            let now = (self.opts.clock)() as f64;
            urls = rank_sources(&urls, &stats.snapshot(), now, &ScoreOptions::default());
        }
        let first = urls.first().cloned().ok_or(SwarmplayError::NoWebSeed)?;
        let cancel = o.cancel.child_token();
        let progress = Arc::new(Mutex::new(Progress { src: first, ..Progress::default() }));
        let (ready_tx, ready) = watch::channel(None);
        let (completed_tx, completed) = watch::channel(None);
        let download = Download {
            client: self.client.clone(),
            opts: self.opts.clone(),
            urls,
            progress: progress.clone(),
            cancel: cancel.clone(),
        };
        // It runs in the background: the caller plays from `src` while the file arrives.
        tokio::spawn(async move {
            let is_ready = download.find_source().await;
            ready_tx.send_replace(Some(is_ready.clone()));
            let data = match is_ready {
                Ok(()) => download.whole_file().await,
                Err(e) => Err(e),
            };
            completed_tx.send_replace(Some(data));
        });
        Ok(Arc::new(HttpSession { progress, ready, completed, _stop: cancel.drop_guard() }))
    }
}

#[derive(Default)]
struct Progress {
    src: String,
    origin: Option<String>,
    by_host: BytesByHost,
}

fn lock(p: &Mutex<Progress>) -> MutexGuard<'_, Progress> {
    p.lock().unwrap_or_else(|e| e.into_inner())
}

struct Download {
    client: Arc<dyn HttpClient>,
    opts: HttpTransportOptions,
    urls: Vec<String>,
    progress: Arc<Mutex<Progress>>,
    cancel: CancellationToken,
}

impl Download {
    /// Record how a host did, so the next song starts from the best one.
    fn note(&self, url: &str, outcome: ProbeOutcome) {
        let (Some(stats), Some(key)) = (&self.opts.stats, source_key(url)) else { return };
        let now = (self.opts.clock)() as f64;
        stats.update(&key, &|prev| {
            if outcome.ok { record_success(prev, outcome.ms) } else { record_failure(prev, now) }
        });
    }

    async fn find_source(&self) -> Result<()> {
        let probe = |url: String| async move {
            let t0 = Instant::now();
            let head = self.client.send(HttpRequest::new("HEAD", url));
            // A hung mirror must not stall playback, so each probe has a time limit.
            let answer = timeout(self.opts.probe_timeout, head).await;
            let ok = matches!(answer, Ok(Ok(r)) if r.ok());
            ProbeOutcome { ok, ms: t0.elapsed().as_secs_f64() * 1000.0 }
        };
        let race = RaceOptions {
            cancel: self.cancel.clone(),
            ..RaceOptions::new(self.opts.hedge.min(self.opts.probe_timeout))
        };
        match race_sources(&self.urls, probe, &race, |url, o| self.note(url, o)).await? {
            Some(winner) => {
                lock(&self.progress).src = winner;
                Ok(())
            }
            None if self.urls.len() > 1 => Err(SwarmplayError::Http(format!(
                "Source unavailable (none of {} sources answered).",
                self.urls.len()
            ))),
            None => Err(SwarmplayError::Http(format!("Source unavailable ({}).", self.urls[0]))),
        }
    }

    /// Download from the source that answered first, then from the others in order if it breaks.
    async fn whole_file(&self) -> Result<Bytes> {
        let src = lock(&self.progress).src.clone();
        let others = self.urls.iter().filter(|u| **u != src);
        let mut last = SwarmplayError::Http("Download failed.".into());
        for url in std::iter::once(&src).chain(others) {
            let result = tokio::select! {
                () = self.cancel.cancelled() => return Err(SwarmplayError::Aborted),
                r = self.one_file(url) => r,
            };
            match result {
                Ok(data) => {
                    lock(&self.progress).origin = Some(url.clone());
                    return Ok(data);
                }
                Err(e) => {
                    self.note(url, ProbeOutcome { ok: false, ms: 0.0 });
                    last = e;
                }
            }
        }
        Err(last)
    }

    async fn one_file(&self, url: &str) -> Result<Bytes> {
        let host = source_key(url).unwrap_or_else(|| url.to_owned());
        let request = HttpRequest::new("GET", url);
        let mut res = self.client.send(request).await.map_err(SwarmplayError::Http)?;
        if !res.ok() {
            return Err(SwarmplayError::Http(format!("Download failed ({}).", res.status)));
        }
        let mut out = BytesMut::new();
        while let Some(chunk) = res.body.next().await {
            let chunk = chunk.map_err(SwarmplayError::Http)?;
            *lock(&self.progress).by_host.entry(host.clone()).or_default() += chunk.len() as u64;
            out.extend_from_slice(&chunk);
        }
        Ok(out.freeze())
    }
}

struct HttpSession {
    progress: Arc<Mutex<Progress>>,
    ready: watch::Receiver<Option<Result<()>>>,
    completed: watch::Receiver<Option<Result<Bytes>>>,
    /// Stops the background download when the session is dropped.
    _stop: DropGuard,
}

/// Wait for the background task's answer. If the task is gone, the download was cancelled.
async fn settled<T: Clone>(rx: &watch::Receiver<Option<Result<T>>>) -> Result<T> {
    let mut rx = rx.clone();
    match rx.wait_for(Option::is_some).await {
        Ok(v) => v.clone().unwrap_or(Err(SwarmplayError::Aborted)),
        Err(_) => Err(SwarmplayError::Aborted),
    }
}

#[async_trait]
impl TrackSession for HttpSession {
    fn src(&self) -> String {
        lock(&self.progress).src.clone()
    }

    async fn ready(&self) -> Result<()> {
        settled(&self.ready).await
    }

    async fn completed(&self) -> Result<Bytes> {
        settled(&self.completed).await
    }

    fn bytes(&self) -> BytesBySource {
        let webseed = lock(&self.progress).by_host.values().sum();
        BytesBySource { webseed, ..Default::default() }
    }

    fn web_bytes(&self) -> BytesByHost {
        lock(&self.progress).by_host.clone()
    }

    fn origin(&self) -> Option<String> {
        lock(&self.progress).origin.clone()
    }
}
