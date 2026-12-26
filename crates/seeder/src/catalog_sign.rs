//! The channel's key, and signing `seed.json` into the manifest the apps read. Every tool signs through
//! [`sign_catalog`], so there is exactly one signing path.

use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use serde_json::json;
use swarmplay_core::{
    cache::system_clock,
    js::iso_string,
    manifest::{
        ChannelInfo, ChannelKeys, MANIFEST_VERSION, Manifest, ManifestTrack, generate_channel_keys,
        sign_manifest, verify_manifest,
    },
};

use crate::{
    config::Config,
    files::{Access, read_json, read_json_if_there, write_file, write_json},
    seed_file::{SeedFile, SeedTrack},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Signed {
    pub tracks: usize,
    pub blocked: usize,
}

/// Create the channel's key pair. It refuses to replace one, because subscribers have pinned the old key.
pub fn keygen(cfg: &Config) -> Result<String> {
    let path = cfg.key_file.display();
    ensure!(
        !cfg.key_file.exists(),
        "{path} already exists. Delete it only if you really want a NEW channel identity \
         (subscribers pin the old key)."
    );
    let keys = generate_channel_keys()?;
    write_json(&cfg.key_file, &keys, Access::Private)?;
    println!("wrote {path} (keep it private; it is git-ignored)\npublic key: {}", keys.public_key);
    Ok(keys.public_key)
}

pub fn read_blocked(cfg: &Config) -> Result<Vec<String>> {
    Ok(read_json_if_there(&cfg.blocked_file)?.unwrap_or_default())
}

/// The signed entry, or `None` if the song was not built yet.
fn manifest_track(t: &SeedTrack) -> Option<ManifestTrack> {
    Some(ManifestTrack {
        title: t.title.clone(),
        artist: t.artist.clone(),
        album: t.album.clone(),
        duration_s: t.duration_s,
        infohash: t.infohash.clone()?,
        sha256: t.sha256.clone()?,
        size_bytes: t.size_bytes?,
        format: t.format,
        bitrate_kbps: t.bitrate_kbps,
        license: t.license.clone(),
        license_url: t.license_url.clone(),
        source_url: t.source_url.clone(),
        cover_url: None,
        web_seed_url: t.web_seed_url.clone(),
        mirrors: t.mirrors.clone(),
        loudness_lufs: t.loudness_lufs,
        torrent_url: t.torrent_url.clone(),
    })
}

pub fn sign_catalog(cfg: &Config) -> Result<Signed> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Channel {
        name: String,
        description: Option<String>,
        report_url: Option<String>,
    }
    let keys: ChannelKeys = read_json_if_there(&cfg.key_file)?
        .context("No channel key yet. Run `swarmplay catalog keygen` first.")?;
    let channel: Channel = if cfg.channel_file.exists() {
        read_json(&cfg.channel_file)?
    } else {
        Channel { name: "My channel".into(), description: None, report_url: None }
    };

    let mut tracks = Vec::new();
    for t in &SeedFile::read(&cfg.seed_json)?.tracks {
        match manifest_track(t) {
            Some(m) => tracks.push(m),
            None => eprintln!(
                "skipping \"{}\": run `swarmplay catalog build` first (no hashes yet)",
                t.title
            ),
        }
    }
    let now = system_clock()();
    let manifest = Manifest {
        v: MANIFEST_VERSION,
        channel: ChannelInfo {
            name: channel.name.clone(),
            public_key: keys.public_key.clone(),
            description: channel.description,
            report_url: channel.report_url,
        },
        // Seconds since the epoch: it only goes up, without keeping any state, which is what the
        // anti-rollback check needs.
        seq: (now / 1000) as u64,
        updated_at: iso_string(now),
        tracks,
        blocked: read_blocked(cfg)?,
    };
    let signed = sign_manifest(&manifest, &keys.private_key)?;

    // Never publish something our own verifier would reject.
    let check = verify_manifest(&serde_json::to_value(&signed)?, &keys.public_key)
        .context("self-check failed")?;
    for w in &check.warnings {
        eprintln!("dropped: {w}");
    }
    let out = &cfg.catalog_out_dir;
    let write = |name: &str, json: String| {
        write_file(&out.join(name), format!("{json}\n").as_bytes(), Access::Normal)
    };
    write("default.json", serde_json::to_string(&signed)?)?;
    let pointer = json!({
        "name": channel.name,
        "publicKey": keys.public_key,
        "manifestUrl": "/catalog/default.json",
    });
    write("channel.json", pointer.to_string())?;
    let result = Signed { tracks: check.tracks.len(), blocked: check.blocked.len() };
    println!(
        "signed {} tracks, {} blocked hashes -> {}/default.json",
        result.tracks,
        result.blocked,
        out.display()
    );
    Ok(result)
}
