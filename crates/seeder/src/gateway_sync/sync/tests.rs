//! The sync against a fake gateway that serves objects in ranges.

use std::sync::Mutex;

use async_trait::async_trait;
use serde_json::{Value, json};
use swarmplay_core::http::{HttpRequest, HttpResponse};

use super::*;
use crate::dashboard::testing::Project;

/// A bucket behind a gateway. Every other request for a part of a file fails.
#[derive(Default)]
struct Gateway {
    objects: Mutex<BTreeMap<String, (Vec<u8>, String)>>,
    downloads: Mutex<u32>,
    busy: Mutex<u32>,
}

impl Gateway {
    fn put(&self, key: &str, data: &[u8], mime: &str) {
        self.objects.lock().unwrap().insert(key.into(), (data.to_vec(), mime.into()));
    }

    fn mime(&self, key: &str) -> String {
        self.objects.lock().unwrap()[key].1.clone()
    }

    fn list(&self) -> Value {
        let row = |(k, (data, mime)): (&String, &(Vec<u8>, String))| {
            let etag = sha256_hex([data, mime.as_bytes()].concat());
            json!({ "key": k, "size": data.len(), "etag": etag, "contentType": mime })
        };
        json!({ "contents": self.objects.lock().unwrap().iter().map(row).collect::<Vec<_>>() })
    }
}

#[async_trait]
impl HttpClient for Gateway {
    async fn send(&self, req: HttpRequest) -> Result<HttpResponse, String> {
        if req.url.ends_with("/objects") {
            let mut busy = self.busy.lock().unwrap();
            if *busy > 0 {
                *busy -= 1;
                let error = json!({ "error": { "code": "TelegramUnavailable", "retryAfter": 5 } });
                return Ok(HttpResponse::new(503, error.to_string()));
            }
            return Ok(HttpResponse::new(200, self.list().to_string()));
        }
        if req.url.ends_with("/copy") {
            let body: Value = serde_json::from_slice(&req.body.unwrap()).unwrap();
            let (key, mime) =
                (body["key"].as_str().unwrap(), body["contentType"].as_str().unwrap());
            self.objects.lock().unwrap().get_mut(key).unwrap().1 = mime.into();
            let etag = self.list()["contents"]
                .as_array()
                .unwrap()
                .iter()
                .find(|o| o["key"] == key)
                .unwrap()["etag"]
                .clone();
            return Ok(HttpResponse::new(200, json!({ "etag": etag }).to_string()));
        }
        let mut downloads = self.downloads.lock().unwrap();
        *downloads += 1;
        if *downloads % 2 == 1 {
            return Err("connection reset".into());
        }
        let key = req.url.rsplit('/').next().unwrap();
        let (_, range) = req.headers.iter().find(|(k, _)| k == "range").unwrap();
        let (a, b) = range.strip_prefix("bytes=").unwrap().split_once('-').unwrap();
        let (a, b): (usize, usize) = (a.parse().unwrap(), b.parse().unwrap());
        Ok(HttpResponse::new(206, self.objects.lock().unwrap()[key].0[a..=b].to_vec()))
    }
}

/// A 10 s FLAC header with title and artist tags, then filler.
fn flac(title: &str, artist: Option<&str>, size: usize) -> Vec<u8> {
    let mut info = vec![0; 10];
    info.extend(((44_100u64 << 44) | (0x2f << 36) | 441_000).to_be_bytes());
    info.extend([0; 16]);
    let mut tags = 0u32.to_le_bytes().to_vec();
    let list: Vec<String> = [Some(format!("TITLE={title}")), artist.map(|a| format!("ARTIST={a}"))]
        .into_iter()
        .flatten()
        .collect();
    tags.extend((list.len() as u32).to_le_bytes());
    for t in list {
        tags.extend((t.len() as u32).to_le_bytes());
        tags.extend(t.as_bytes());
    }
    let block = |kind: u8, body: &[u8]| [&[kind, 0, 0, body.len() as u8], body].concat();
    let mut file = [&b"fLaC"[..], &block(0, &info), &block(0x84, &tags)].concat();
    file.resize(size, 7);
    file
}

struct Setup {
    p: Project,
    web: Arc<Gateway>,
    settings: GatewaySyncConfig,
}

impl Setup {
    fn new() -> Self {
        let mut p = Project::new();
        p.studio.cfg.gateway_hashes_file = p.path("hashes.json");
        let settings = GatewaySyncConfig {
            base_url: "http://127.0.0.1:8787".into(),
            public_url: "https://h.ts.net:8443".into(),
            bucket: "personal".into(),
            ..GatewaySyncConfig::default()
        };
        Self { p, web: Arc::default(), settings }
    }

    async fn sync(&self, opts: SyncOptions) -> Result<SyncResult> {
        run_sync(&self.p.studio.cfg, &self.settings, self.web.clone(), &opts).await
    }
}

fn own_work() -> Option<Terms> {
    Some(Terms { license: "CC0".into(), own_work: true, ..Terms::default() })
}

fn auto() -> SyncOptions {
    SyncOptions { auto_add: own_work(), quiet: true, ..SyncOptions::default() }
}

#[tokio::test]
async fn a_new_file_is_added_relabelled_and_served() {
    let s = Setup::new();
    s.web.put("Song.flac", &flac("Song", Some("Me"), 9_000_000), "audio/x-flac");
    s.web.put("notes.txt", b"hello", "text/plain");
    let r = s.sync(auto()).await.unwrap();
    assert_eq!(r, SyncResult { changed: true, added: vec!["Song".into()], skipped: vec![] });
    assert_eq!(s.web.mime("Song.flac"), "audio/flac");

    let t = &s.p.songs()[0];
    assert_eq!((t.slug.as_str(), t.duration_s, t.bitrate_kbps), ("me-song", 10.0, 7200.0));
    assert_eq!(
        t.web_seed_url.as_deref(),
        Some("https://h.ts.net:8443/v1/buckets/personal/objects/Song.flac")
    );
    let sha = t.sha256.clone().unwrap();
    let torrent = s.p.path(&format!("apps/web/public/catalog/torrents/{sha}.flac.torrent"));
    let meta = Metainfo::parse(&fs::read(torrent).unwrap()).unwrap();
    assert_eq!(
        (meta.name.as_str(), Some(meta.infohash_hex())),
        ("me-song.flac", t.infohash.clone())
    );
    assert!(meta.matches(&fs::read(s.p.path(&t.file)).unwrap()));
    assert_eq!(s.p.catalog()["manifest"]["tracks"][0]["sha256"], json!(sha));

    // The next run knows the file already, by its new label too, and downloads nothing.
    let before = *s.web.downloads.lock().unwrap();
    assert_eq!(s.sync(auto()).await.unwrap(), SyncResult::default());
    assert_eq!(*s.web.downloads.lock().unwrap(), before);
}

#[tokio::test]
async fn without_terms_a_new_file_is_only_listed() {
    let s = Setup::new();
    s.web.put("Song.flac", &flac("Song", Some("Me"), 500), "audio/flac");
    let r = s.sync(SyncOptions::default()).await.unwrap();
    assert!(!r.changed && r.skipped[0].contains("not in the catalog yet"));
    assert!(s.p.songs().is_empty());
    let dry = SyncOptions { dry_run: true, ..auto() };
    assert!(!s.sync(dry).await.unwrap().changed && s.p.songs().is_empty());

    let request = |key: &str| AddRequest {
        key: key.into(),
        terms: own_work().unwrap(),
        title: Some("Other".into()),
        ..AddRequest::default()
    };
    let add = |key| SyncOptions { add: Some(request(key)), ..SyncOptions::default() };
    assert!(s.sync(add("none.flac")).await.unwrap_err().to_string().contains("is not in bucket"));
    assert_eq!(s.sync(add("Song.flac")).await.unwrap().added, ["Other"]);
}

#[tokio::test]
async fn a_refused_song_does_not_stop_the_others() {
    let s = Setup::new();
    s.web.put("a.flac", &flac("No artist", None, 500), "audio/flac");
    s.web.put("b.flac", &flac("Same", Some("Me"), 600), "audio/flac");
    s.web.put("c.flac", &flac("Same", Some("Me"), 700), "audio/flac");
    let r = s.sync(auto()).await.unwrap();
    assert_eq!(r.added, ["Same", "Same"]);
    assert!(r.skipped[0].contains("a.flac: Title and artist"), "{r:?}");
    let slugs: Vec<_> = s.p.songs().into_iter().map(|t| t.slug).collect();
    assert_eq!(slugs, ["me-same", "me-same-2"], "each song keeps its own file");
}

#[tokio::test]
async fn a_blocked_file_is_never_served() {
    let s = Setup::new();
    let data = flac("Song", Some("Me"), 500);
    s.web.put("Song.flac", &data, "audio/x-flac");
    write_json(&s.p.studio.cfg.blocked_file, &[sha256_hex(&data)], Access::Normal).unwrap();
    assert_eq!(s.sync(auto()).await.unwrap(), SyncResult::default());
    assert!(s.p.songs().is_empty() && s.web.mime("Song.flac") == "audio/x-flac");
}

#[tokio::test]
async fn stops_when_an_infohash_would_change() {
    let s = Setup::new();
    s.web.put("Song.flac", &flac("Song", Some("Me"), 500), "audio/flac");
    s.sync(auto()).await.unwrap();
    let mut seed = SeedFile::read(&s.p.studio.cfg.seed_json).unwrap();
    seed.tracks[0].infohash = Some("a".repeat(40));
    seed.tracks[0].web_seed_url = None;
    seed.write(&s.p.studio.cfg.seed_json).unwrap();
    assert!(s.sync(auto()).await.unwrap_err().to_string().contains("infohash would change"));
}

#[tokio::test(start_paused = true)]
async fn waits_for_a_gateway_that_is_still_connecting() {
    let s = Setup::new();
    *s.web.busy.lock().unwrap() = 3;
    let start = tokio::time::Instant::now();
    s.sync(auto()).await.unwrap();
    assert_eq!(start.elapsed().as_secs(), 15);
}
