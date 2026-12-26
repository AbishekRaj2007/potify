//! "Mirror on site": copy a song into the web app's public folder, so that the deployed site serves it too
//! and it plays while the publisher's machine is off (`docs/guide/site-mirror.md`).
//!
//! The copy goes to `apps/web/public/mirror/`, not to the git-ignored `public/audio/`, because it must be
//! committed and deployed. The size is capped: free static hosts limit file sizes and bandwidth.

use std::fs;

use anyhow::Result;
use serde::Serialize;
use swarmplay_core::{
    audio_format::{AUDIO_HEAD_BYTES, format_mismatch},
    hash::sha256_hex,
    js::to_fixed,
    manifest::MAX_MIRRORS,
};
use url::Url;

use super::{Studio, find_song, refuse};
use crate::{
    butterdb::is_https_or_local,
    catalog_sign::sign_catalog,
    files::{Access, write_file},
    seed_file::SeedFile,
};

/// The address of the site alone: https (phones refuse plain http), or a local development server.
fn clean_site_url(raw: Option<&str>) -> Result<String> {
    let Some(raw) = raw.map(str::trim).filter(|u| !u.is_empty()) else {
        refuse!("Set SITE_URL (your deployed site, e.g. https://you.vercel.app) first.");
    };
    let Ok(url) = Url::parse(raw) else { refuse!("SITE_URL is not a link: {raw}") };
    if !is_https_or_local(raw) {
        refuse!("SITE_URL must be https (phones refuse plain http).");
    }
    if !url.path().trim_matches('/').is_empty() || url.query().is_some() || url.fragment().is_some()
    {
        refuse!("SITE_URL must be just the site address, with no path.");
    }
    Ok(url.origin().ascii_serialization())
}

#[derive(Debug, Serialize)]
pub struct SiteMirror {
    pub url: String,
    /// The copy, from the repository root. The publisher commits it.
    pub file: String,
    pub mirrors: Vec<String>,
}

pub fn mirror_on_site(studio: &Studio, sha256: &str) -> Result<SiteMirror> {
    let cfg = &studio.cfg;
    let site = clean_site_url(cfg.site_url.as_deref())?;
    let mut seed = SeedFile::read_or_new(&cfg.seed_json)?;
    let track = find_song(&mut seed, sha256)?;
    let Ok(data) = fs::read(cfg.repo_root.join(&track.file)) else {
        refuse!("The local file is missing ({}); it is needed to copy it.", track.file);
    };
    if data.len() as u64 > cfg.site_mirror_max_bytes {
        let mb = |n: f64, digits| to_fixed(n / 1_048_576.0, digits);
        refuse!(
            "This file is {} MB; the site mirror limit is {} MB (SITE_MIRROR_MAX_MB). Free hosts limit \
             file size and bandwidth.",
            mb(data.len() as f64, 1),
            mb(cfg.site_mirror_max_bytes as f64, 0)
        );
    }
    if sha256_hex(&data) != sha256 {
        refuse!("The local file no longer matches the catalog hash; it was not copied.");
    }
    if let Some(problem) = format_mismatch(&data[..data.len().min(AUDIO_HEAD_BYTES)], track.format)
    {
        refuse!("{problem}");
    }

    let name = format!("{sha256}.{}", track.format.ext());
    let url = format!("{site}/mirror/{name}");
    track.mirrors.retain(|m| *m != url);
    if track.web_seed_url.as_ref() != Some(&url) {
        if track.mirrors.len() >= MAX_MIRRORS {
            refuse!("This song already has {MAX_MIRRORS} mirrors; remove one first.");
        }
        track.mirrors.push(url.clone());
    }
    let mirrors = track.mirrors.clone();
    write_file(&cfg.web_public().join("mirror").join(&name), &data, Access::Normal)?;
    seed.write(&cfg.seed_json)?;
    sign_catalog(cfg)?;
    Ok(SiteMirror { url, file: format!("apps/web/public/mirror/{name}"), mirrors })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dashboard::testing::{Project, m4a, track};

    const SITE: &str = "https://swarm.example";

    /// A project with one song and its local file.
    fn project() -> (Project, String) {
        let mut p = Project::new();
        let data = m4a("song");
        let mut t = track();
        let sha = sha256_hex(&data);
        t.sha256 = Some(sha.clone());
        t.infohash = Some("a".repeat(40));
        t.size_bytes = Some(data.len() as u64);
        t.web_seed_url = Some("https://mac.example/x.m4a".into());
        fs::create_dir_all(p.path("catalog/audio")).unwrap();
        fs::write(p.path(&t.file), data).unwrap();
        SeedFile { version: 1, tracks: vec![t] }.write(&p.studio.cfg.seed_json).unwrap();
        p.studio.cfg.site_url = Some(format!("{SITE}/"));
        (p, sha)
    }

    #[test]
    fn copies_the_identical_file_and_adds_the_mirror_once() {
        let (p, sha) = project();
        let out = mirror_on_site(&p.studio, &sha).unwrap();
        assert_eq!(out.url, format!("{SITE}/mirror/{sha}.m4a"));
        assert_eq!(sha256_hex(fs::read(p.path(&out.file)).unwrap()), sha);
        assert_eq!(p.catalog()["manifest"]["tracks"][0]["mirrors"][0], out.url);
        let again = mirror_on_site(&p.studio, &sha).unwrap();
        assert_eq!((again.mirrors, p.songs()[0].mirrors.len()), (vec![out.url], 1));
    }

    #[test]
    fn copies_nothing_when_a_check_fails() {
        let (mut p, sha) = project();
        let error = |p: &Project| mirror_on_site(&p.studio, &sha).unwrap_err().to_string();
        let limit = std::mem::replace(&mut p.studio.cfg.site_mirror_max_bytes, 100);
        assert!(error(&p).contains("mirror limit"));
        p.studio.cfg.site_mirror_max_bytes = limit;
        fs::write(p.path("catalog/audio/s.m4a"), m4a("edited")).unwrap();
        assert!(error(&p).contains("no longer matches"));
        fs::remove_file(p.path("catalog/audio/s.m4a")).unwrap();
        assert!(error(&p).contains("missing"));
        assert!(!p.studio.cfg.web_public().join("mirror").exists());
    }

    #[test]
    fn accepts_only_a_plain_site_address() {
        let clean = |u| clean_site_url(Some(u));
        assert_eq!(clean("https://swarm.example/").unwrap(), SITE);
        assert_eq!(clean("http://localhost:3100").unwrap(), "http://localhost:3100");
        let error = |u| clean_site_url(u).unwrap_err().to_string();
        assert!(error(None).contains("Set SITE_URL"));
        assert!(error(Some("swarm")).contains("not a link"));
        assert!(error(Some("http://swarm.example")).contains("https"));
        assert!(error(Some("https://swarm.example/app")).contains("no path"));
    }
}
