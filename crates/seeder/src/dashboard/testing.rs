//! A fake bucket, a fake internet and a throwaway project for the tests.

use std::{
    collections::BTreeMap,
    fs,
    path::Path,
    sync::{Arc, Mutex},
};

use async_trait::async_trait;
use bytes::Bytes;
use serde_json::json;
use swarmplay_core::http::{HttpClient, HttpRequest, HttpResponse};

use super::Studio;
use crate::{
    butterdb::ButterConfig,
    catalog_sign::keygen,
    config::Config,
    seed_file::{SeedFile, SeedTrack},
};

const BUCKET: &str = "http://127.0.0.1:9000/songs";

type Answer = Box<dyn Fn(&HttpRequest) -> Result<HttpResponse, String> + Send + Sync>;

/// The bucket of [`store`]. Requests to other addresses go to `answer`.
#[derive(Default)]
pub struct FakeWeb {
    objects: Mutex<BTreeMap<String, Bytes>>,
    answer: Mutex<Option<Answer>>,
}

impl FakeWeb {
    pub fn stored(&self) -> Vec<String> {
        self.objects.lock().unwrap().keys().cloned().collect()
    }

    pub fn put(&self, key: &str, data: &'static [u8]) {
        self.objects.lock().unwrap().insert(key.into(), Bytes::from_static(data));
    }

    pub fn answer(
        &self,
        f: impl Fn(&HttpRequest) -> Result<HttpResponse, String> + Send + Sync + 'static,
    ) {
        *self.answer.lock().unwrap() = Some(Box::new(f));
    }

    fn bucket(&self, req: HttpRequest, key: &str) -> HttpResponse {
        let mut objects = self.objects.lock().unwrap();
        match req.method {
            "PUT" => drop(objects.insert(key.into(), req.body.unwrap_or_default())),
            "DELETE" => drop(objects.remove(key)),
            "GET" => {
                let row = |(k, v): (&String, &Bytes)| {
                    format!("<Contents><Key>{k}</Key><Size>{}</Size></Contents>", v.len())
                };
                return HttpResponse::new(200, objects.iter().map(row).collect::<String>());
            }
            _ => return objects.get(key).map_or(reply(404, None), |b| reply(200, Some(b.len()))),
        }
        reply(200, None)
    }
}

#[async_trait]
impl HttpClient for FakeWeb {
    async fn send(&self, req: HttpRequest) -> Result<HttpResponse, String> {
        if let Some(path) = req.url.strip_prefix(BUCKET) {
            let key = path.trim_start_matches('/').split('?').next().unwrap_or_default().to_owned();
            return Ok(self.bucket(req, &key));
        }
        self.answer.lock().unwrap().as_ref().map_or(Err("no such host".into()), |f| f(&req))
    }
}

/// An empty answer that may report a size.
pub fn reply(status: u16, size: Option<usize>) -> HttpResponse {
    let res = HttpResponse::new(status, "");
    match size {
        Some(n) => res.with_header("content-length", &n.to_string()),
        None => res,
    }
}

pub fn store() -> ButterConfig {
    ButterConfig {
        endpoint: "http://127.0.0.1:9000".into(),
        public_url: "https://h.ts.net".into(),
        bucket: "songs".into(),
        access_key_id: "k".into(),
        secret_access_key: "s".into(),
        ..ButterConfig::default()
    }
}

pub fn track() -> SeedTrack {
    serde_json::from_value(json!({
        "id": "1", "slug": "s", "title": "T", "artist": "A", "durationS": 1, "format": "aac",
        "bitrateKbps": 128, "license": "CC0", "licenseUrl": "https://x.example",
        "sourceUrl": "https://x.example", "file": "catalog/audio/s.m4a",
    }))
    .unwrap()
}

/// Bytes that start like an M4A file, so the format check passes.
pub fn m4a(filler: &str) -> Vec<u8> {
    [b"\0\0\0\x20ftypM4A ", filler.repeat(100).as_bytes()].concat()
}

/// A project folder with a channel key, and a dashboard on the fake network. No ffmpeg.
pub struct Project {
    pub dir: tempfile::TempDir,
    pub web: Arc<FakeWeb>,
    pub studio: Studio,
}

impl Project {
    pub fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let env = |name: &str| (name == "FFMPEG_PATH").then(|| "/no/ffmpeg".to_owned());
        let cfg = Config::load(dir.path(), &env);
        SeedFile::default().write(&cfg.seed_json).unwrap();
        keygen(&cfg).unwrap();
        let web = Arc::new(FakeWeb::default());
        let studio = Studio::new(cfg, store(), web.clone());
        Self { dir, web, studio }
    }

    pub fn songs(&self) -> Vec<SeedTrack> {
        SeedFile::read(&self.studio.cfg.seed_json).unwrap().tracks
    }

    /// The signed catalog, or null.
    pub fn catalog(&self) -> serde_json::Value {
        let file = self.studio.cfg.catalog_out_dir.join("default.json");
        fs::read(file).map_or(json!(null), |b| serde_json::from_slice(&b).unwrap())
    }

    pub fn path(&self, p: &str) -> std::path::PathBuf {
        self.dir.path().join(Path::new(p))
    }
}
