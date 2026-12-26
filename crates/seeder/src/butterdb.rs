//! The shared song store (ButterDB, or anything with the S3 API): `swarmplay catalog push-butterdb` and
//! `ls-butterdb`. Publisher side only. See `docs/guide/cloud-storage.md`.
//!
//! Its settings are outside the repository, in `~/.swarmplay/butterdb.json` (mode 0600). `endpoint` is where
//! this machine reaches the S3 API, and `publicUrl` is what listeners use.
//!
//! Objects are named `<sha256>.<ext>`. So a second run skips what is stored already, and a changed file
//! can never overwrite an old one.

use std::{fs, path::Path, sync::Arc};

use anyhow::{Context, Result, bail, ensure};
use bytes::Bytes;
use serde::Deserialize;
use swarmplay_core::{
    audio_format::{AUDIO_HEAD_BYTES, format_mismatch},
    hash::sha256_hex,
    http::HttpClient,
    js::to_fixed,
    manifest::web_seed_urls,
    s3::{Credentials, S3Client, S3Config},
};

use crate::{
    catalog_sign::sign_catalog,
    config::Config,
    files::{check_private, read_json},
    seed_file::{SeedFile, SeedTrack},
    torrent::{Metainfo, make_torrent},
};

/// No `Debug`: it holds a secret key.
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ButterConfig {
    pub endpoint: String,
    pub public_url: String,
    pub bucket: String,
    pub region: String,
    pub access_key_id: String,
    pub secret_access_key: String,
}

impl Default for ButterConfig {
    fn default() -> Self {
        Self {
            endpoint: String::new(),
            public_url: String::new(),
            bucket: String::new(),
            region: "us-east-1".into(),
            access_key_id: String::new(),
            secret_access_key: String::new(),
        }
    }
}

impl ButterConfig {
    pub fn load(file: &Path) -> Result<Self> {
        let shown = file.display();
        ensure!(
            file.exists(),
            "No {shown}. See docs/guide/cloud-storage.md for the one-time setup."
        );
        check_private(file)?;
        read_json::<Self>(file)?.checked().with_context(|| shown.to_string())
    }

    /// Tidy the values, or say which one is wrong.
    pub fn checked(mut self) -> Result<Self> {
        for (name, value) in [
            ("endpoint", &mut self.endpoint),
            ("publicUrl", &mut self.public_url),
            ("bucket", &mut self.bucket),
            ("region", &mut self.region),
            ("accessKeyId", &mut self.access_key_id),
            ("secretAccessKey", &mut self.secret_access_key),
        ] {
            *value = value.trim().trim_end_matches('/').to_owned();
            ensure!(!value.is_empty(), "\"{name}\" is missing");
        }
        // The phone app refuses song links that are not https, and browsers block mixed content.
        ensure!(
            is_https_or_local(&self.public_url),
            "\"publicUrl\" must be https:// (use Tailscale Funnel or a tunnel)"
        );
        Ok(self)
    }

    /// Public address of the bucket.
    pub fn public_base(&self) -> String {
        format!("{}/{}", self.public_url, self.bucket)
    }

    pub fn client(&self, http: Arc<dyn HttpClient>) -> S3Client {
        let credentials = Credentials {
            access_key_id: self.access_key_id.clone(),
            secret_access_key: self.secret_access_key.clone(),
            region: self.region.clone(),
        };
        S3Client::new(S3Config { endpoint: self.endpoint.clone(), credentials }, http)
    }
}

/// `https://`, or plain http to this machine.
pub fn is_https_or_local(url: &str) -> bool {
    let Ok(u) = url::Url::parse(url) else { return false };
    let local = matches!(u.host_str(), Some("localhost" | "127.0.0.1"));
    u.scheme() == "https" || (u.scheme() == "http" && local)
}

/// The client for every request of the tools. Like Node's `fetch`, it does not use a system proxy, which
/// would not reach the stores on this machine.
pub fn http_client() -> Arc<dyn HttpClient> {
    let client = reqwest::Client::builder().no_proxy().user_agent("swarmplay").build();
    Arc::new(client.expect("the TLS setup is fixed at compile time"))
}

/// Store the bytes unless an object of that name and size is there. Returns whether it uploaded them.
async fn put_if_missing(
    s3: &S3Client,
    bucket: &str,
    key: &str,
    data: Bytes,
    mime: &str,
) -> Result<bool> {
    if s3.head_object(bucket, key).await? == Some(data.len() as u64) {
        return Ok(false);
    }
    s3.put_object(bucket, key, data, mime).await?;
    Ok(true)
}

#[derive(Debug, PartialEq, Eq)]
pub struct Pushed {
    pub uploaded: bool,
    pub key: String,
}

/// Store a song and its `.torrent`, and point the entry at them.
pub async fn push_track(
    s3: &S3Client,
    store: &ButterConfig,
    t: &mut SeedTrack,
    file: &Path,
    trackers: &[String],
) -> Result<Pushed> {
    let data = fs::read(file).with_context(|| format!("cannot read {}", file.display()))?;
    // Never upload bytes whose real format is not the listed one, such as a WAV called FLAC.
    if let Some(problem) = format_mismatch(&data[..data.len().min(AUDIO_HEAD_BYTES)], t.format) {
        bail!("{}: {problem}", t.slug);
    }
    let name = file.file_name().context("no file name")?.to_string_lossy();
    let ext = name.rsplit_once('.').map(|(_, e)| e.to_lowercase()).unwrap_or_default();
    let sha256 = sha256_hex(&data);
    let key = format!("{sha256}.{ext}");
    let torrent_key = format!("{key}.torrent");
    let url = format!("{}/{key}", store.public_base());

    // The .torrent is built again so that its web seed is the store. The infohash covers only the file and
    // its name, so if it changes, something is badly wrong.
    let sources = web_seed_urls(Some(&url), &t.mirrors);
    let torrent = make_torrent(&name, &data, trackers, &sources);
    let infohash = Metainfo::parse(&torrent)?.infohash_hex();
    if let Some(old) = t.infohash.as_ref().filter(|old| **old != infohash) {
        bail!("{}: infohash changed ({old} -> {infohash}); run `swarmplay catalog build`", t.slug);
    }

    let size = data.len() as u64;
    let audio = put_if_missing(s3, &store.bucket, &key, data.into(), t.format.mime()).await?;
    let mime = "application/x-bittorrent";
    let meta = put_if_missing(s3, &store.bucket, &torrent_key, torrent.into(), mime).await?;

    t.sha256 = Some(sha256);
    t.size_bytes = Some(size);
    t.infohash = Some(infohash);
    t.torrent_url = Some(format!("{url}.torrent"));
    t.web_seed_url = Some(url);
    Ok(Pushed { uploaded: audio || meta, key })
}

/// `swarmplay catalog push-butterdb`: upload every song, point the catalog at the store, sign it again.
pub async fn push_all(cfg: &Config, http: Arc<dyn HttpClient>) -> Result<()> {
    let store = ButterConfig::load(&cfg.butterdb_file)?;
    let s3 = store.client(http);
    let mut seed = SeedFile::read(&cfg.seed_json)?;
    ensure!(!seed.tracks.is_empty(), "catalog/seed.json has no tracks yet.");
    for t in &mut seed.tracks {
        ensure!(
            !t.license.is_empty() && !t.source_url.is_empty(),
            "{}: no license/source; refusing to upload (rule 1)",
            t.slug
        );
        let file = cfg.repo_root.join(&t.file);
        let pushed = push_track(&s3, &store, t, &file, &cfg.trackers).await?;
        let done = if pushed.uploaded { "uploaded" } else { "already stored" };
        println!("{done}  {} -> {}", t.file_name(), pushed.key);
    }
    seed.write(&cfg.seed_json)?;
    sign_catalog(cfg).map(drop)
}

/// `swarmplay catalog ls-butterdb`: what is stored, with sizes and public links. Read-only.
pub async fn list(cfg: &Config, http: Arc<dyn HttpClient>) -> Result<()> {
    let store = ButterConfig::load(&cfg.butterdb_file)?;
    let objects = store.client(http).list_objects(&store.bucket).await?;
    for o in &objects {
        println!("{:>10}  {}/{}", o.size, store.public_base(), o.key);
    }
    let total: u64 = objects.iter().map(|o| o.size).sum();
    let mib = to_fixed(total as f64 / 1_048_576.0, 2);
    println!("\n{} objects, {mib} MiB in \"{}\"", objects.len(), store.bucket);
    Ok(())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::dashboard::testing::{FakeWeb, m4a, store, track};

    fn setup(bytes: &[u8]) -> (tempfile::TempDir, std::path::PathBuf, Arc<FakeWeb>, S3Client) {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("t.m4a");
        fs::write(&file, bytes).unwrap();
        let web = Arc::new(FakeWeb::default());
        let s3 = store().client(web.clone());
        (dir, file, web, s3)
    }

    #[tokio::test]
    async fn refuses_bytes_of_another_format() {
        let (_dir, file, web, s3) = setup(b"RIFF\x24\0\0\0WAVEfmt xxxxxxxxxxx");
        let e = push_track(&s3, &store(), &mut track(), &file, &[]).await.unwrap_err();
        assert!(e.to_string().contains("WAV, not aac"), "{e}");
        assert!(web.stored().is_empty());
    }

    #[tokio::test]
    async fn uploads_once_and_points_the_song_at_the_store() {
        let (_dir, file, web, s3) = setup(&m4a("bytes are bytes"));
        let mut t = track();
        let trackers = ["ws://localhost:8000".to_owned()];
        assert!(push_track(&s3, &store(), &mut t, &file, &trackers).await.unwrap().uploaded);
        let sha = t.sha256.clone().unwrap();
        assert_eq!(web.stored(), [format!("{sha}.m4a"), format!("{sha}.m4a.torrent")]);
        let url = format!("https://h.ts.net/songs/{sha}.m4a");
        assert_eq!(t.torrent_url, Some(format!("{url}.torrent")));
        assert_eq!(t.web_seed_url, Some(url));
        let before = t.clone();
        assert!(!push_track(&s3, &store(), &mut t, &file, &trackers).await.unwrap().uploaded);
        assert_eq!(t, before);
    }

    #[tokio::test]
    async fn refuses_to_change_an_infohash() {
        let (_dir, file, web, s3) = setup(&m4a("abc"));
        let mut t = track();
        t.infohash = Some("a".repeat(40));
        let e = push_track(&s3, &store(), &mut t, &file, &[]).await.unwrap_err();
        assert!(e.to_string().contains("infohash changed"), "{e}");
        assert!(web.stored().is_empty());
    }

    #[test]
    fn settings_need_every_field_and_a_public_https_address() {
        let check = |change: serde_json::Value| {
            let mut c = json!({
                "endpoint": "http://127.0.0.1:9000/", "publicUrl": "https://h.ts.net/", "bucket": "b",
                "accessKeyId": "k", "secretAccessKey": "s",
            });
            c.as_object_mut().unwrap().extend(change.as_object().unwrap().clone());
            serde_json::from_value::<ButterConfig>(c).unwrap().checked()
        };
        let ok = check(json!({})).unwrap();
        assert_eq!(
            (ok.public_base().as_str(), ok.region.as_str()),
            ("https://h.ts.net/b", "us-east-1")
        );
        assert!(check(json!({ "publicUrl": "http://localhost:9000" })).is_ok());
        let error = |c| check(c).err().unwrap().to_string();
        assert!(error(json!({ "publicUrl": "http://example.com" })).contains("https"));
        assert!(error(json!({ "publicUrl": "http://localhost.example.com" })).contains("https"));
        assert!(error(json!({ "bucket": " " })).contains("\"bucket\" is missing"));
    }

    #[cfg(unix)]
    #[test]
    fn a_settings_file_that_others_can_read_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("butterdb.json");
        assert!(ButterConfig::load(&file).err().unwrap().to_string().contains("one-time setup"));
        fs::write(&file, "{}").unwrap();
        fs::set_permissions(&file, std::os::unix::fs::PermissionsExt::from_mode(0o644)).unwrap();
        assert!(ButterConfig::load(&file).err().unwrap().to_string().contains("chmod 600"));
    }
}
