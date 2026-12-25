//! From an audio file and `seed.json` to a signed catalog, in a throwaway project folder.

use std::{fs, path::Path};

use serde_json::{Value, json};
use swarmplay_core::{hash::sha256_hex, manifest::verify_manifest};
use swarmplay_seeder::{
    build_catalog::build_catalog,
    catalog_sign::{Signed, keygen, sign_catalog},
    config::Config,
    seed_file::SeedFile,
    torrent::Metainfo,
};

fn project(root: &Path) -> Config {
    fs::create_dir_all(root.join("catalog/audio")).unwrap();
    fs::write(root.join("catalog/audio/tone.m4a"), b"\0\0\0\x20ftypM4A not really audio").unwrap();
    let channel = json!({ "name": "Test", "reportUrl": "mailto:me@example.org" });
    fs::write(root.join("catalog/channel.json"), channel.to_string()).unwrap();
    let track = |id: &str, file: &str| {
        json!({
            "id": id, "slug": id, "title": id, "artist": "A", "durationS": 10, "format": "aac",
            "bitrateKbps": 128, "license": "CC0", "licenseUrl": "https://example.org/cc0",
            "sourceUrl": "https://example.org/tone", "file": file, "infohash": null, "sha256": null,
            "sizeBytes": null, "torrentUrl": null, "webSeedUrl": null, "loudnessLufs": -14.5,
            "mirrors": ["https://mirror.example/tone.m4a"],
        })
    };
    let seed = json!({ "version": 1, "tracks": [track("tone", "catalog/audio/tone.m4a")] });
    fs::write(root.join("catalog/seed.json"), seed.to_string()).unwrap();
    Config::load(root, &|name| (name == "FFMPEG_PATH").then(|| "/no/ffmpeg".into()))
}

fn read(path: &Path) -> Value {
    serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
}

#[tokio::test]
async fn builds_and_signs_a_catalog_that_devices_accept() {
    let dir = tempfile::tempdir().unwrap();
    let cfg = project(dir.path());
    assert!(sign_catalog(&cfg).unwrap_err().to_string().contains("keygen"));
    let public_key = keygen(&cfg).unwrap();
    assert!(keygen(&cfg).unwrap_err().to_string().contains("already exists"));

    // Not built yet, so there is nothing to list.
    assert_eq!(sign_catalog(&cfg).unwrap(), Signed { tracks: 0, blocked: 0 });
    build_catalog(&cfg).await.unwrap();
    assert_eq!(sign_catalog(&cfg).unwrap(), Signed { tracks: 1, blocked: 0 });

    let signed = read(&cfg.catalog_out_dir.join("default.json"));
    let v = verify_manifest(&signed, &public_key).unwrap();
    let t = &v.tracks[0];
    assert_eq!(v.channel.report_url.as_deref(), Some("mailto:me@example.org"));
    assert_eq!(t.web_seed_url.as_deref(), Some("http://localhost:3100/audio/tone.m4a"));
    assert_eq!(t.torrent_url.as_deref(), Some("http://localhost:3100/torrents/tone.m4a.torrent"));
    assert_eq!(t.loudness_lufs, Some(-14.5), "kept when ffmpeg is missing");
    let audio = fs::read(cfg.web_public().join("audio/tone.m4a")).unwrap();
    assert_eq!(t.sha256, sha256_hex(&audio));

    let torrent = fs::read(cfg.torrents_dir.join("tone.m4a.torrent")).unwrap();
    let meta = Metainfo::parse(&torrent).unwrap();
    assert_eq!(meta.infohash_hex(), t.infohash);
    assert_eq!(meta.web_seeds, t.web_seed_urls());
    let pointer = read(&cfg.catalog_out_dir.join("channel.json"));
    assert_eq!(pointer["publicKey"], public_key);

    // Building again changes nothing: the files are the same byte for byte.
    let before = fs::read(&cfg.seed_json).unwrap();
    build_catalog(&cfg).await.unwrap();
    assert_eq!(fs::read(&cfg.seed_json).unwrap(), before);
    assert_eq!(fs::read(cfg.torrents_dir.join("tone.m4a.torrent")).unwrap(), torrent);
}

#[tokio::test]
async fn a_blocked_song_leaves_the_catalog() {
    let dir = tempfile::tempdir().unwrap();
    let cfg = project(dir.path());
    let public_key = keygen(&cfg).unwrap();
    build_catalog(&cfg).await.unwrap();
    let sha = SeedFile::read(&cfg.seed_json).unwrap().tracks[0].sha256.clone().unwrap();
    fs::write(&cfg.blocked_file, json!([sha]).to_string()).unwrap();
    assert_eq!(sign_catalog(&cfg).unwrap(), Signed { tracks: 0, blocked: 1 });
    let signed = read(&cfg.catalog_out_dir.join("default.json"));
    assert!(verify_manifest(&signed, &public_key).unwrap().blocked.contains(&sha));
}

#[tokio::test]
async fn a_missing_audio_file_is_named() {
    let dir = tempfile::tempdir().unwrap();
    let cfg = project(dir.path());
    fs::remove_file(dir.path().join("catalog/audio/tone.m4a")).unwrap();
    assert!(build_catalog(&cfg).await.unwrap_err().to_string().contains("tone.m4a"));
}
