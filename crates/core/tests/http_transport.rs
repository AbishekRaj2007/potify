//! The HTTP transport over a fake network, with the TypeScript cases.

use std::{
    collections::HashSet,
    sync::{Arc, Mutex},
    time::Duration,
};

use async_trait::async_trait;
use bytes::Bytes;
use futures_util::{StreamExt, stream};
use serde_json::json;
use swarmplay_core::{
    error::SwarmplayError,
    fetch::{
        HttpTransport, HttpTransportOptions, MemoryStatsStore, SessionOptions, SourceStatsMap,
        SourceStatsStore, TrackSession, Transport, record_failure, record_success,
    },
    http::{HttpClient, HttpRequest, HttpResponse},
    types::{BytesByHost, CatalogTrack},
};

const A: &str = "https://a.example/s.m4a";
const B: &str = "https://b.example/s.m4a";
const C: &str = "https://c.example/s.m4a";

fn track(primary: Option<&str>, mirrors: &[&str]) -> CatalogTrack {
    serde_json::from_value(json!({
        "id": "t", "title": "T", "artist": "A", "durationS": 10, "infohash": "a", "sha256": "b",
        "sizeBytes": 3, "format": "aac", "bitrateKbps": 128, "license": "CC0", "status": "active",
        "webSeedUrl": primary, "mirrors": mirrors,
    }))
    .unwrap()
}

/// `down` sources refuse HEAD, `broken` ones fail half-way through the GET, `hung` ones never answer.
#[derive(Default)]
struct Net {
    down: Vec<&'static str>,
    broken: Vec<&'static str>,
    hung: Vec<&'static str>,
    calls: Mutex<Vec<String>>,
}

#[async_trait]
impl HttpClient for Net {
    async fn send(&self, req: HttpRequest) -> Result<HttpResponse, String> {
        self.calls.lock().unwrap().push(format!("{} {}", req.method, req.url));
        let is = |list: &[&str]| list.contains(&req.url.as_str());
        if is(&self.hung) {
            std::future::pending::<()>().await;
        }
        if req.method == "HEAD" {
            return Ok(HttpResponse::new(if is(&self.down) { 503 } else { 200 }, ""));
        }
        let mut res = HttpResponse::new(200, vec![9, 8, 7]);
        if is(&self.broken) {
            let chunks = [Ok(Bytes::from_static(&[9])), Err("connection reset".into())];
            res.body = stream::iter(chunks).boxed();
        }
        Ok(res)
    }
}

async fn open_with(
    net: Net,
    t: &CatalogTrack,
    opts: HttpTransportOptions,
) -> Arc<dyn TrackSession> {
    HttpTransport::new(Arc::new(net), opts).open(t, SessionOptions::default()).await.unwrap()
}

async fn open(net: Net) -> Arc<dyn TrackSession> {
    open_with(net, &track(Some(A), &[B, C]), HttpTransportOptions::default()).await
}

#[tokio::test(start_paused = true)]
async fn downloads_the_file_and_counts_the_bytes_as_web_seed() {
    let s = open(Net::default()).await;
    s.ready().await.unwrap();
    assert_eq!(s.src(), A);
    assert_eq!(s.completed().await.unwrap().as_ref(), [9, 8, 7]);
    assert_eq!(s.bytes().webseed, 3);
}

#[tokio::test(start_paused = true)]
async fn refuses_a_song_without_a_web_source() {
    let t = HttpTransport::new(Arc::new(Net::default()), HttpTransportOptions::default());
    let r = t.open(&track(None, &[]), SessionOptions::default()).await;
    assert_eq!(r.err(), Some(SwarmplayError::NoWebSeed));
}

#[tokio::test(start_paused = true)]
async fn streams_from_the_first_source_that_answers() {
    let s = open(Net { down: vec![A], ..Net::default() }).await;
    s.ready().await.unwrap();
    assert_eq!(s.src(), B);
    s.completed().await.unwrap();
    assert_eq!(s.origin().as_deref(), Some(B));
}

#[tokio::test(start_paused = true)]
async fn moves_the_download_to_the_next_source_when_one_breaks_mid_way() {
    let s = open(Net { broken: vec![A], ..Net::default() }).await;
    assert_eq!(s.completed().await.unwrap().as_ref(), [9, 8, 7], "no bytes of the broken try");
    assert_eq!(s.src(), A);
    assert_eq!(s.origin().as_deref(), Some(B));
    // Every byte is credited to the host that sent it, the wasted one included.
    let want = [("https://a.example".to_owned(), 1), ("https://b.example".to_owned(), 3)];
    assert_eq!(s.web_bytes(), BytesByHost::from(want));
}

#[tokio::test(start_paused = true)]
async fn a_source_that_hangs_does_not_stall_playback() {
    let s = open(Net { hung: vec![A], ..Net::default() }).await;
    tokio::time::timeout(Duration::from_secs(1), s.ready()).await.unwrap().unwrap();
    assert_eq!(s.src(), B);
    s.completed().await.unwrap();
}

#[tokio::test(start_paused = true)]
async fn never_uses_an_excluded_source() {
    let net = Arc::new(Net::default());
    let t = HttpTransport::new(net.clone(), HttpTransportOptions::default());
    let opts = SessionOptions { exclude: HashSet::from([A.into()]), ..Default::default() };
    let s = t.open(&track(Some(A), &[B, C]), opts).await.unwrap();
    s.completed().await.unwrap();
    assert_eq!(s.src(), B);
    assert!(net.calls.lock().unwrap().iter().all(|c| !c.contains(A)));
}

#[tokio::test(start_paused = true)]
async fn fails_only_when_every_source_is_down() {
    let s = open(Net { down: vec![A, B, C], ..Net::default() }).await;
    let e = s.ready().await.unwrap_err();
    assert!(e.to_string().contains("none of 3 sources"), "{e}");
    assert!(s.completed().await.is_err());
    let one = Net { down: vec![A], ..Net::default() };
    let s = open_with(one, &track(Some(A), &[]), HttpTransportOptions::default()).await;
    assert!(s.ready().await.unwrap_err().to_string().contains(A));
}

#[tokio::test(start_paused = true)]
async fn plays_a_song_that_only_has_mirrors() {
    let t = track(None, &[C]);
    let s = open_with(Net::default(), &t, HttpTransportOptions::default()).await;
    s.ready().await.unwrap();
    assert_eq!(s.src(), C);
}

#[tokio::test(start_paused = true)]
async fn cancelling_stops_the_download() {
    let opts = SessionOptions::default();
    let cancel = opts.cancel.clone();
    let net = Net { hung: vec![A], ..Net::default() };
    let t = HttpTransport::new(Arc::new(net), HttpTransportOptions::default());
    let s = t.open(&track(Some(A), &[]), opts).await.unwrap();
    cancel.cancel();
    assert_eq!(s.ready().await, Err(SwarmplayError::Aborted));
    assert_eq!(s.completed().await, Err(SwarmplayError::Aborted));
}

// ---- choosing by this device's health record ----

async fn with_stats(net: Net, initial: SourceStatsMap) -> (Arc<dyn TrackSession>, SourceStatsMap) {
    let stats = Arc::new(MemoryStatsStore::new(initial));
    let opts = HttpTransportOptions { stats: Some(stats.clone()), ..Default::default() };
    let s = open_with(net, &track(Some(A), &[B]), opts).await;
    s.completed().await.unwrap();
    (s, stats.snapshot())
}

fn now_ms() -> f64 {
    swarmplay_core::cache::system_clock()() as f64
}

#[tokio::test(start_paused = true)]
async fn prefers_a_mirror_known_to_be_faster_and_avoids_a_host_that_just_failed() {
    let known = SourceStatsMap::from([
        ("https://a.example".into(), record_success(None, 900.0)),
        ("https://b.example".into(), record_success(None, 40.0)),
    ]);
    assert_eq!(with_stats(Net::default(), known).await.0.src(), B);
    let failed = [("https://a.example".into(), record_failure(None, now_ms()))];
    assert_eq!(with_stats(Net::default(), failed.into()).await.0.src(), B);
}

#[tokio::test(start_paused = true)]
async fn records_probes_and_broken_downloads_per_host() {
    let count = |m: &SourceStatsMap, h: &str| m.get(h).map(|s| (s.successes, s.failures));
    let net = Net { down: vec![A], ..Net::default() };
    let (_, m) = with_stats(net, SourceStatsMap::new()).await;
    assert_eq!(count(&m, "https://a.example"), Some((0, 1)));
    assert_eq!(count(&m, "https://b.example"), Some((1, 0)));
    let net = Net { broken: vec![A], ..Net::default() };
    let (_, m) = with_stats(net, SourceStatsMap::new()).await;
    assert_eq!(count(&m, "https://a.example"), Some((1, 1)));
}
