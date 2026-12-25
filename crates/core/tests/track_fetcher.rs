//! `TrackFetcher` with fake transports: fetch order, fallbacks, verification and reports.

use std::{
    collections::HashSet,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicI64, AtomicUsize, Ordering::SeqCst},
    },
};

use async_trait::async_trait;
use bytes::Bytes;
use serde_json::json;
use swarmplay_core::{
    error::SwarmplayError,
    fetch::{
        CacheOutcome, CachedTrack, FetchOptions, Result, SessionOptions, StoreOutcome, TrackCache,
        TrackFetcher, TrackFetcherDeps, TrackSession, Transport, TransportKind,
    },
    hash::sha256_hex,
    peer_locality::{BytesByPath, PeerPath},
    types::{BytesByHost, BytesBySource, CatalogTrack, Pool, TrackStatus},
};
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

const GOOD: &[u8] = b"hello swarm";
const BAD: &[u8] = b"hello swarn";
const A: &str = "https://a.example/s.m4a";
const B: &str = "https://b.example/s.m4a";

fn track(primary: Option<&str>, mirrors: &[&str]) -> CatalogTrack {
    serde_json::from_value(json!({
        "id": "t1", "title": "T", "artist": "A", "durationS": 10, "infohash": "a".repeat(40),
        "sha256": sha256_hex(GOOD), "sizeBytes": GOOD.len(), "format": "aac", "bitrateKbps": 128,
        "license": "CC0", "status": "active", "webSeedUrl": primary, "mirrors": mirrors,
    }))
    .unwrap()
}

// ---- fakes ----

/// What one fake session does.
#[derive(Clone, Default)]
struct Script {
    data: &'static [u8],
    mix: BytesBySource,
    web: BytesByHost,
    paths: BytesByPath,
    /// `ready` fails.
    fails: bool,
    /// `ready` never answers.
    hangs: bool,
    /// The download waits for this.
    hold: Option<Arc<Notify>>,
    origin: Option<String>,
}

fn peers(data: &'static [u8], n: u64) -> Script {
    Script { data, mix: BytesBySource { peers: n, ..Default::default() }, ..Default::default() }
}

fn web(data: &'static [u8], n: u64) -> Script {
    Script { data, mix: BytesBySource { webseed: n, ..Default::default() }, ..Default::default() }
}

#[async_trait]
impl TrackSession for Script {
    fn src(&self) -> String {
        "blob:x".into()
    }
    async fn ready(&self) -> Result<()> {
        if self.hangs {
            std::future::pending::<()>().await;
        }
        if self.fails { Err(SwarmplayError::Other("no peers".into())) } else { Ok(()) }
    }
    async fn completed(&self) -> Result<Bytes> {
        if let Some(hold) = &self.hold {
            hold.notified().await;
        }
        Ok(Bytes::from_static(self.data))
    }
    fn bytes(&self) -> BytesBySource {
        self.mix
    }
    fn web_bytes(&self) -> BytesByHost {
        self.web.clone()
    }
    fn peer_path_bytes(&self) -> BytesByPath {
        self.paths.clone()
    }
    fn origin(&self) -> Option<String> {
        self.origin.clone()
    }
}

struct Fake<F> {
    script: F,
    opened: AtomicUsize,
    prefetched: AtomicUsize,
}

/// A transport whose sessions follow `script`, which sees the excluded sources.
fn transport<F: Fn(&HashSet<String>) -> Script + Send + Sync>(script: F) -> Arc<Fake<F>> {
    Arc::new(Fake { script, opened: AtomicUsize::new(0), prefetched: AtomicUsize::new(0) })
}

#[async_trait]
impl<F: Fn(&HashSet<String>) -> Script + Send + Sync> Transport for Fake<F> {
    async fn open(&self, _: &CatalogTrack, o: SessionOptions) -> Result<Arc<dyn TrackSession>> {
        self.opened.fetch_add(1, SeqCst);
        Ok(Arc::new((self.script)(&o.exclude)))
    }
    async fn prefetch(&self, _: &CatalogTrack, _: SessionOptions) -> Result<()> {
        self.prefetched.fetch_add(1, SeqCst);
        Ok(())
    }
}

#[derive(Default)]
struct Cache {
    hit: bool,
    released: Arc<AtomicBool>,
    stored: Mutex<Vec<Pool>>,
}

struct Release(Arc<AtomicBool>);
impl Drop for Release {
    fn drop(&mut self) {
        self.0.store(true, SeqCst);
    }
}

#[async_trait]
impl TrackCache for Cache {
    async fn open(&self, _: &str) -> Result<Option<CachedTrack>> {
        if !self.hit {
            return Ok(None);
        }
        let guard: Box<dyn Send + Sync> = Box::new(Release(self.released.clone()));
        Ok(Some(CachedTrack { src: "blob:cache".into(), size_bytes: 11, guard: Some(guard) }))
    }
    async fn store(&self, _: &CatalogTrack, _: &Bytes, pool: Pool) -> Result<StoreOutcome> {
        self.stored.lock().unwrap().push(pool);
        Ok(StoreOutcome::Cached)
    }
}

impl Cache {
    fn count(&self) -> usize {
        self.stored.lock().unwrap().len()
    }
}

fn deps(cache: &Arc<Cache>) -> TrackFetcherDeps {
    TrackFetcherDeps::new(cache.clone())
}

// ---- tests ----

#[tokio::test]
async fn serves_from_the_cache_first_with_no_network_bytes() {
    let cache = Arc::new(Cache { hit: true, ..Default::default() });
    let swarm = transport(|_| peers(GOOD, 1));
    let f = TrackFetcher::new(TrackFetcherDeps { swarm: Some(swarm.clone()), ..deps(&cache) });
    let h = f.fetch(&track(Some(A), &[]), FetchOptions::default()).await.unwrap();
    let r = h.done().await.unwrap();
    assert_eq!((h.transport, r.cached), (TransportKind::Cache, CacheOutcome::Already));
    assert_eq!(r.source_mix, BytesBySource { cache: 11, peers: 0, webseed: 0 });
    assert_eq!(swarm.opened.load(SeqCst), 0);
    assert!(!cache.released.load(SeqCst), "the file is held while the song plays");
    drop(h);
    assert!(cache.released.load(SeqCst));
}

#[tokio::test]
async fn then_peers_and_verifies_caches_and_reports_once() {
    let cache = Arc::new(Cache::default());
    let reports = Arc::new(AtomicUsize::new(0));
    let seen = reports.clone();
    let script = Script { mix: BytesBySource { cache: 0, peers: 7, webseed: 4 }, ..peers(GOOD, 0) };
    let f = TrackFetcher::new(TrackFetcherDeps {
        swarm: Some(transport(move |_| script.clone())),
        on_report: Arc::new(move |_| {
            seen.fetch_add(1, SeqCst);
        }),
        ..deps(&cache)
    });
    let opts = FetchOptions { pool: Pool::Pinned, ..Default::default() };
    let r = f.fetch(&track(Some(A), &[]), opts).await.unwrap().done().await.unwrap();
    assert_eq!((r.transport, r.cached), (TransportKind::Swarm, CacheOutcome::Cached));
    assert_eq!((r.source_mix.peers, r.source_mix.webseed), (7, 4));
    assert_eq!(*cache.stored.lock().unwrap(), [Pool::Pinned]);
    assert_eq!(reports.load(SeqCst), 1);
}

#[tokio::test]
async fn counts_time_to_first_audio_from_the_request_for_a_song_fetched_ahead() {
    let time = Arc::new(AtomicI64::new(0));
    let (clock, hold) = (time.clone(), Arc::new(Notify::new()));
    let script = Script { hold: Some(hold.clone()), ..peers(GOOD, 11) };
    let f = TrackFetcher::new(TrackFetcherDeps {
        swarm: Some(transport(move |_| script.clone())),
        clock: Arc::new(move || clock.load(SeqCst)),
        ..deps(&Arc::new(Cache::default()))
    });
    let h = f.fetch(&track(Some(A), &[]), FetchOptions::default()).await.unwrap();
    time.store(15_000, SeqCst); // the previous song is still playing
    h.mark_requested();
    time.store(15_200, SeqCst);
    h.mark_first_audio();
    h.mark_requested(); // too late: the first audio is already recorded
    hold.notify_one();
    assert_eq!(h.done().await.unwrap().ttfa_ms, 200);
}

#[tokio::test]
async fn reports_peer_bytes_by_path() {
    let paths = BytesByPath::from([(PeerPath::Lan, 4), (PeerPath::Direct, 7)]);
    let script = Script { paths: paths.clone(), ..peers(GOOD, 11) };
    let swarm = transport(move |_| script.clone());
    let f = TrackFetcher::new(TrackFetcherDeps {
        swarm: Some(swarm),
        ..deps(&Arc::new(Cache::default()))
    });
    let h = f.fetch(&track(Some(A), &[]), FetchOptions::default()).await.unwrap();
    assert_eq!(h.done().await.unwrap().peer_paths, paths);
}

#[tokio::test(start_paused = true)]
async fn falls_back_to_http_when_the_swarm_fails_or_is_too_slow() {
    for broken in
        [Script { fails: true, ..Default::default() }, Script { hangs: true, ..Default::default() }]
    {
        for t in [track(Some(A), &[]), track(None, &[B])] {
            let broken = broken.clone();
            let f = TrackFetcher::new(TrackFetcherDeps {
                swarm: Some(transport(move |_| broken.clone())),
                http: Some(transport(|_| web(GOOD, 11))),
                ..deps(&Arc::new(Cache::default()))
            });
            let h = f.fetch(&t, FetchOptions::default()).await.unwrap();
            assert_eq!(h.transport, TransportKind::Http);
            assert_eq!(h.done().await.unwrap().source_mix.webseed, 11);
        }
    }
}

#[tokio::test]
async fn detects_corrupted_data_and_retries_from_the_web_seed() {
    let cache = Arc::new(Cache::default());
    let host = |n| BytesByHost::from([("https://a.example".to_owned(), n)]);
    let f = TrackFetcher::new(TrackFetcherDeps {
        swarm: Some(transport(move |_| Script { web: host(5), ..peers(BAD, 11) })),
        http: Some(transport(move |_| Script { web: host(1), ..web(GOOD, 11) })),
        ..deps(&cache)
    });
    let h = f.fetch(&track(Some(A), &[]), FetchOptions::default()).await.unwrap();
    let r = h.done().await.unwrap();
    assert_eq!((r.integrity_retries, r.transport), (1, TransportKind::Http));
    assert_eq!(r.web_sources, host(6), "summed over every session that ran");
    assert_eq!(cache.count(), 1);
}

#[tokio::test]
async fn never_caches_data_that_fails_verification_twice() {
    let cache = Arc::new(Cache::default());
    let f = TrackFetcher::new(TrackFetcherDeps {
        swarm: Some(transport(|_| peers(BAD, 1))),
        http: Some(transport(|_| web(BAD, 1))),
        ..deps(&cache)
    });
    let h = f.fetch(&track(Some(A), &[]), FetchOptions::default()).await.unwrap();
    assert_eq!(h.done().await.unwrap_err().code(), "integrity");
    assert_eq!(cache.count(), 0);
}

/// HTTP that serves from the first source that is not excluded; `good` says which ones are honest.
fn mirrored(
    good: &'static [&'static str],
    log: Arc<Mutex<Vec<Vec<String>>>>,
) -> Arc<dyn Transport> {
    transport(move |skip| {
        let mut excluded: Vec<_> = skip.iter().cloned().collect();
        excluded.sort();
        log.lock().unwrap().push(excluded);
        let from = [A, B].into_iter().find(|u| !skip.contains(*u)).unwrap();
        let data = if good.contains(&from) { GOOD } else { BAD };
        Script { origin: Some(from.into()), ..web(data, 1) }
    })
}

#[tokio::test]
async fn skips_a_mirror_that_served_bad_bytes_and_verifies_the_next_one() {
    let (cache, log) = (Arc::new(Cache::default()), Arc::new(Mutex::new(vec![])));
    let f = TrackFetcher::new(TrackFetcherDeps {
        swarm: Some(transport(|_| peers(BAD, 1))),
        http: Some(mirrored(&[B], log.clone())),
        ..deps(&cache)
    });
    let h = f.fetch(&track(Some(A), &[B]), FetchOptions::default()).await.unwrap();
    assert_eq!(h.done().await.unwrap().integrity_retries, 2);
    assert_eq!(*log.lock().unwrap(), [vec![], vec![A.to_owned()]]);
    assert_eq!(cache.count(), 1);
}

#[tokio::test]
async fn fails_and_caches_nothing_when_every_mirror_is_bad() {
    let (cache, log) = (Arc::new(Cache::default()), Arc::new(Mutex::new(vec![])));
    let f = TrackFetcher::new(TrackFetcherDeps {
        swarm: Some(transport(|_| peers(BAD, 1))),
        http: Some(mirrored(&[], log.clone())),
        ..deps(&cache)
    });
    let h = f.fetch(&track(Some(A), &[B]), FetchOptions::default()).await.unwrap();
    assert_eq!(h.done().await.unwrap_err().code(), "integrity");
    assert_eq!((log.lock().unwrap().len(), cache.count()), (2, 0));
}

#[tokio::test]
async fn refuses_blocked_hashes() {
    let t = track(Some(A), &[]);
    let banned = t.sha256.clone();
    let f = TrackFetcher::new(TrackFetcherDeps {
        is_blocked: Arc::new(move |h| h == banned),
        swarm: Some(transport(|_| peers(GOOD, 1))),
        ..deps(&Arc::new(Cache::default()))
    });
    assert_eq!(f.fetch(&t, FetchOptions::default()).await.unwrap_err().code(), "blocked");
    let f = TrackFetcher::new(deps(&Arc::new(Cache::default())));
    let t = CatalogTrack { status: TrackStatus::Blocked, ..t };
    assert_eq!(f.fetch(&t, FetchOptions::default()).await.unwrap_err().code(), "blocked");
}

#[tokio::test]
async fn says_unavailable_when_nothing_can_serve_the_song() {
    let f = TrackFetcher::new(TrackFetcherDeps {
        swarm: Some(transport(|_| Script { fails: true, ..Default::default() })),
        http: Some(transport(|_| web(GOOD, 1))),
        ..deps(&Arc::new(Cache::default()))
    });
    let r = f.fetch(&track(None, &[]), FetchOptions::default()).await;
    assert_eq!(r.unwrap_err(), SwarmplayError::Unavailable);
}

#[tokio::test(start_paused = true)]
async fn cancelling_stops_the_start_and_the_download() {
    let f = |script: Script| {
        TrackFetcher::new(TrackFetcherDeps {
            swarm: Some(transport(move |_| script.clone())),
            http: Some(transport(|_| web(GOOD, 1))),
            ..deps(&Arc::new(Cache::default()))
        })
    };
    // While starting: it must not fall back to HTTP.
    let opts = FetchOptions::default();
    let cancel = opts.cancel.clone();
    tokio::spawn(async move { cancel.cancel() });
    let hangs = f(Script { hangs: true, ..Default::default() });
    let r = hangs.fetch(&track(Some(A), &[]), opts).await;
    assert_eq!(r.unwrap_err(), SwarmplayError::Aborted);
    // While downloading.
    let held = f(Script { hold: Some(Arc::new(Notify::new())), ..peers(GOOD, 1) });
    let h = held.fetch(&track(Some(A), &[]), FetchOptions::default()).await.unwrap();
    h.cancel();
    assert_eq!(h.done().await.unwrap_err(), SwarmplayError::Aborted);
}

#[tokio::test]
async fn prefetch_warms_the_swarm_only_for_songs_that_are_not_cached() {
    let swarm = transport(|_| peers(GOOD, 1));
    for (hit, want) in [(false, 1), (true, 1)] {
        let cache = Arc::new(Cache { hit, ..Default::default() });
        let f = TrackFetcher::new(TrackFetcherDeps { swarm: Some(swarm.clone()), ..deps(&cache) });
        f.prefetch(&track(Some(A), &[]), CancellationToken::new()).await.unwrap();
        assert_eq!(swarm.prefetched.load(SeqCst), want);
        assert_eq!(cache.released.load(SeqCst), hit);
    }
}

// ---- the peer path without torrents ----

async fn rtc_or_swarm(
    t: CatalogTrack,
    rtc: Script,
    prefer: bool,
) -> (TransportKind, Arc<Cache>, bool) {
    let cache = Arc::new(Cache::default());
    let f = TrackFetcher::new(TrackFetcherDeps {
        rtc: Some(transport(move |_| rtc.clone())),
        swarm: Some(transport(|_| peers(GOOD, 1))),
        prefer_rtc: Arc::new(move || prefer),
        ..deps(&cache)
    });
    let h = f.fetch(&t, FetchOptions::default()).await.unwrap();
    let ok = h.done().await.is_ok();
    (h.transport, cache, ok)
}

#[tokio::test]
async fn rtc_is_tried_first_without_a_web_seed_or_when_torrents_are_blocked() {
    let good = || peers(GOOD, 3);
    let kind = |r: (TransportKind, _, bool)| (r.0, r.2);
    assert_eq!(
        kind(rtc_or_swarm(track(None, &[]), good(), false).await),
        (TransportKind::Rtc, true)
    );
    assert_eq!(
        kind(rtc_or_swarm(track(Some(A), &[]), good(), false).await).0,
        TransportKind::Swarm
    );
    assert_eq!(kind(rtc_or_swarm(track(Some(A), &[]), good(), true).await).0, TransportKind::Rtc);
    let fails = Script { fails: true, ..Default::default() };
    assert_eq!(kind(rtc_or_swarm(track(None, &[]), fails, false).await).0, TransportKind::Swarm);
}

#[tokio::test]
async fn never_caches_the_wrong_file_from_an_rtc_peer() {
    let (_, cache, ok) = rtc_or_swarm(track(None, &[]), peers(BAD, 1), false).await;
    assert!(!ok);
    assert_eq!(cache.count(), 0);
}
