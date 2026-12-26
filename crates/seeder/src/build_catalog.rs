//! `swarmplay catalog build`: turns the audio files and `seed.json` into a catalog that can be served.
//!
//! For every song: hash it, build its `.torrent`, measure its loudness when ffmpeg is there, fill in the
//! fields of `seed.json`, and copy both files into the web app's public folder for local development.

use std::fs;

use anyhow::{Context, Result};
use swarmplay_core::{hash::sha256_hex, js::to_fixed, manifest::web_seed_urls};

use crate::{
    config::Config,
    files::{Access, write_file},
    loudness_file::measure_file_loudness,
    seed_file::SeedFile,
    torrent::{Metainfo, make_torrent},
};

pub async fn build_catalog(cfg: &Config) -> Result<()> {
    let mut seed = SeedFile::read(&cfg.seed_json)?;
    let base = &cfg.web_seed_base;
    let torrent_base = format!("{}/torrents", base.strip_suffix("/audio").unwrap_or(base));
    let public = cfg.web_public();
    for t in &mut seed.tracks {
        let path = cfg.repo_root.join(&t.file);
        let bytes = fs::read(&path).with_context(|| format!("cannot read {}", path.display()))?;
        let name = t.file_name().to_owned();
        let web_seed_url = format!("{base}/{name}");
        let sources = web_seed_urls(Some(&web_seed_url), &t.mirrors);
        let torrent = make_torrent(&name, &bytes, &cfg.trackers, &sources);
        let torrent_name = format!("{name}.torrent");

        t.sha256 = Some(sha256_hex(&bytes));
        t.size_bytes = Some(bytes.len() as u64);
        let infohash = Metainfo::parse(&torrent)?.infohash_hex();
        t.web_seed_url = Some(web_seed_url);
        t.torrent_url = Some(format!("{torrent_base}/{torrent_name}"));
        // An earlier measurement stays when this one is not possible.
        t.loudness_lufs = measure_file_loudness(&cfg.ffmpeg, &path).await.or(t.loudness_lufs);
        for dir in [&cfg.torrents_dir, &public.join("torrents")] {
            write_file(&dir.join(&torrent_name), &torrent, Access::Normal)?;
        }
        write_file(&public.join("audio").join(&name), &bytes, Access::Normal)?;
        let loud = t.loudness_lufs.map(|l| format!("  {l} LUFS")).unwrap_or_default();
        let size = to_fixed(bytes.len() as f64 / 1024.0, 0);
        println!("{:<22} {infohash}  {size} KiB{loud}", t.slug);
        t.infohash = Some(infohash);
    }
    seed.write(&cfg.seed_json)?;
    println!("\nupdated {}", cfg.seed_json.display());
    Ok(())
}
