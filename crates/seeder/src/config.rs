//! Where everything is, from the environment (`.env.example` lists the variables).

use std::path::{Path, PathBuf};

use crate::files::home_file;

/// Reads one environment variable. A function, so tests do not touch the real environment.
pub type Env<'a> = &'a dyn Fn(&str) -> Option<String>;

pub fn real_env(name: &str) -> Option<String> {
    std::env::var(name).ok()
}

pub const DEFAULT_SITE_MIRROR_MAX_BYTES: u64 = 10 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct Config {
    pub repo_root: PathBuf,
    /// The audio library, which the seeder serves files from.
    pub library_dir: PathBuf,
    pub torrents_dir: PathBuf,
    pub seed_json: PathBuf,
    /// The channel's private signing key. Git-ignored: it never leaves this machine.
    pub key_file: PathBuf,
    pub channel_file: PathBuf,
    pub blocked_file: PathBuf,
    /// Where the signed catalog goes.
    pub catalog_out_dir: PathBuf,
    pub trackers: Vec<String>,
    /// Base address under which the audio files can be fetched over HTTP.
    pub web_seed_base: String,
    /// Bytes per second. `None` is unlimited.
    pub upload_limit: Option<u64>,
    pub ffmpeg: PathBuf,
    pub ffprobe: PathBuf,
    /// Keys for the song store. Outside the repository, readable by this user only.
    pub butterdb_file: PathBuf,
    /// Keys for ButterGateway, and what it is known to store.
    pub gateway_file: PathBuf,
    pub gateway_hashes_file: PathBuf,
    /// The deployed web app, for "Mirror on site".
    pub site_url: Option<String>,
    pub site_mirror_max_bytes: u64,
}

impl Config {
    pub fn load(repo_root: &Path, env: Env) -> Self {
        // An empty variable counts as not set.
        let env = |name: &str| env(name).filter(|v| !v.trim().is_empty());
        let catalog = repo_root.join("catalog");
        let path = |name: &str, default: PathBuf| env(name).map_or(default, PathBuf::from);
        let number =
            |name: &str| env(name).and_then(|v| v.parse::<f64>().ok()).filter(|n| *n > 0.0);
        let trackers = env("TRACKERS").or_else(|| env("NEXT_PUBLIC_TRACKERS"));
        Self {
            library_dir: path("LIBRARY_DIR", catalog.join("audio")),
            torrents_dir: path("TORRENTS_DIR", catalog.join("torrents")),
            seed_json: path("SEED_JSON", catalog.join("seed.json")),
            key_file: path("CHANNEL_KEY_FILE", catalog.join("channel.key.json")),
            channel_file: catalog.join("channel.json"),
            blocked_file: catalog.join("blocked.json"),
            catalog_out_dir: path("CATALOG_OUT_DIR", web_public(repo_root).join("catalog")),
            trackers: trackers
                .as_deref()
                .unwrap_or("ws://localhost:8000")
                .split(',')
                .map(|t| t.trim().to_owned())
                .filter(|t| !t.is_empty())
                .collect(),
            web_seed_base: env("WEB_SEED_BASE")
                .unwrap_or_else(|| "http://localhost:3100/audio".into())
                .trim_end_matches('/')
                .to_owned(),
            upload_limit: number("UPLOAD_LIMIT_BPS").map(|n| n as u64),
            ffmpeg: path("FFMPEG_PATH", "ffmpeg".into()),
            ffprobe: path("FFPROBE_PATH", "ffprobe".into()),
            butterdb_file: path("BUTTERDB_CONFIG", home_file("butterdb.json")),
            gateway_file: path("GATEWAY_CONFIG", home_file("gateway.json")),
            gateway_hashes_file: home_file("gateway-hashes.json"),
            site_url: env("SITE_URL"),
            site_mirror_max_bytes: number("SITE_MIRROR_MAX_MB")
                .map_or(DEFAULT_SITE_MIRROR_MAX_BYTES, |mb| (mb * 1024.0 * 1024.0) as u64),
            repo_root: repo_root.to_owned(),
        }
    }

    /// The web app's static files.
    pub fn web_public(&self) -> PathBuf {
        web_public(&self.repo_root)
    }
}

fn web_public(repo_root: &Path) -> PathBuf {
    ["apps", "web", "public"].iter().fold(repo_root.to_owned(), |p, d| p.join(d))
}

/// The repository: `SWARMPLAY_ROOT`, or the nearest folder upwards that has a `catalog/seed.json`.
pub fn find_repo_root(start: &Path, env: Env) -> Option<PathBuf> {
    env("SWARMPLAY_ROOT").map(PathBuf::from).or_else(|| {
        start.ancestors().find(|d| d.join("catalog/seed.json").is_file()).map(Path::to_owned)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn load(vars: &[(&str, &str)]) -> Config {
        let env = |k: &str| vars.iter().find(|(n, _)| *n == k).map(|(_, v)| v.to_string());
        Config::load(Path::new("/repo"), &env)
    }

    #[test]
    fn has_defaults_for_local_development() {
        let c = load(&[("TRACKERS", ""), ("UPLOAD_LIMIT_BPS", "-1")]);
        assert_eq!(c.library_dir, Path::new("/repo/catalog/audio"));
        assert_eq!(c.catalog_out_dir, Path::new("/repo/apps/web/public/catalog"));
        assert_eq!(c.trackers, ["ws://localhost:8000"]);
        assert_eq!(c.web_seed_base, "http://localhost:3100/audio");
        assert_eq!((c.upload_limit, c.site_mirror_max_bytes), (None, 10 * 1024 * 1024));
    }

    #[test]
    fn reads_the_environment() {
        let c = load(&[
            ("NEXT_PUBLIC_TRACKERS", "wss://a, wss://b ,"),
            ("WEB_SEED_BASE", "https://h/audio/"),
            ("UPLOAD_LIMIT_BPS", "50000"),
            ("SITE_MIRROR_MAX_MB", "25"),
            ("SEED_JSON", "/x/seed.json"),
        ]);
        assert_eq!(c.trackers, ["wss://a", "wss://b"]);
        assert_eq!((c.web_seed_base.as_str(), c.upload_limit), ("https://h/audio", Some(50_000)));
        assert_eq!(c.site_mirror_max_bytes, 25 * 1024 * 1024);
        assert_eq!(c.seed_json, Path::new("/x/seed.json"));
    }

    #[test]
    fn finds_the_repository_from_a_folder_inside_it() {
        let dir = tempfile::tempdir().unwrap();
        let deep = dir.path().join("crates/seeder");
        std::fs::create_dir_all(&deep).unwrap();
        std::fs::create_dir_all(dir.path().join("catalog")).unwrap();
        assert_eq!(find_repo_root(&deep, &|_| None), None);
        std::fs::write(dir.path().join("catalog/seed.json"), "{}").unwrap();
        assert_eq!(find_repo_root(&deep, &|_| None).unwrap(), dir.path());
    }
}
