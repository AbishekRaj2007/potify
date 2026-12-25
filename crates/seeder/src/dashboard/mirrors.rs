//! Mirrors: more web addresses that serve the same bytes (`docs/multi-source.md`). The list goes into
//! `seed.json` and is signed, so only the channel's owner can change it.
//!
//! The check here is a convenience. Listeners never trust a mirror: every download is compared with the
//! catalog's SHA-256.

use std::time::Duration;

use anyhow::Result;
use swarmplay_core::{http::HttpRequest, licenses::is_http_url, manifest::MAX_MIRRORS};
use tokio::time::timeout;

use super::{Studio, find_song, refuse};
use crate::{catalog_sign::sign_catalog, seed_file::SeedFile};

const TIME_LIMIT: Duration = Duration::from_secs(10);

/// Replace the mirrors of a song. Every link must answer, and with the size of the song.
pub async fn set_mirrors(studio: &Studio, sha256: &str, input: &[String]) -> Result<Vec<String>> {
    let mut seed = SeedFile::read_or_new(&studio.cfg.seed_json)?;
    let track = find_song(&mut seed, sha256)?;
    let mut mirrors: Vec<String> = Vec::new();
    for url in input.iter().map(|u| u.trim()).filter(|u| !u.is_empty()) {
        // Phones refuse plain http, and browsers block it on an https page.
        if !url.starts_with("https://") || !is_http_url(url) {
            refuse!("Not an https link: {}", url.chars().take(80).collect::<String>());
        }
        if track.web_seed_url.as_deref() != Some(url) && !mirrors.iter().any(|m| m == url) {
            mirrors.push(url.to_owned());
        }
    }
    if mirrors.len() > MAX_MIRRORS {
        refuse!("At most {MAX_MIRRORS} mirrors.");
    }
    for url in &mirrors {
        let head = studio.http.send(HttpRequest::new("HEAD", url));
        let Ok(Ok(res)) = timeout(TIME_LIMIT, head).await else { refuse!("Could not reach {url}") };
        if !res.ok() {
            refuse!("{url} answered {}.", res.status);
        }
        if let (Some(size), Some(len)) = (track.size_bytes, res.content_length().filter(|n| *n > 0))
            && size != len
        {
            refuse!(
                "{url} is {len} bytes but the song is {size}: a mirror must be the identical file."
            );
        }
    }
    track.mirrors.clone_from(&mirrors);
    seed.write(&studio.cfg.seed_json)?;
    sign_catalog(&studio.cfg)?;
    Ok(mirrors)
}

#[cfg(test)]
mod tests {
    use swarmplay_core::hash::sha256_hex;

    use super::*;
    use crate::dashboard::testing::{Project, reply, track};

    const M: &str = "https://m1.example/a.m4a";
    const PRIMARY: &str = "https://h.ts.net/songs/a.m4a";

    fn project() -> (Project, String) {
        let p = Project::new();
        let mut t = track();
        let sha = sha256_hex("song");
        t.sha256 = Some(sha.clone());
        t.infohash = Some("a".repeat(40));
        t.size_bytes = Some(1000);
        t.web_seed_url = Some(PRIMARY.into());
        SeedFile { version: 1, tracks: vec![t] }.write(&p.studio.cfg.seed_json).unwrap();
        (p, sha)
    }

    #[tokio::test]
    async fn saves_checked_links_without_the_primary_or_duplicates() {
        let (p, sha) = project();
        p.web.answer(|_| Ok(reply(200, Some(1000))));
        let input = [M, PRIMARY, " https://m1.example/a.m4a ", ""].map(String::from);
        assert_eq!(set_mirrors(&p.studio, &sha, &input).await.unwrap(), [M]);
        assert_eq!(p.songs()[0].mirrors, [M]);
        assert_eq!(p.catalog()["manifest"]["tracks"][0]["mirrors"][0], M);
        set_mirrors(&p.studio, &sha, &[]).await.unwrap();
        assert!(p.songs()[0].mirrors.is_empty());
    }

    #[tokio::test]
    async fn refuses_links_that_listeners_could_not_use() {
        let (p, sha) = project();
        let error = async |sha: &str, links: &[&str]| {
            let links: Vec<String> = links.iter().map(|l| l.to_string()).collect();
            set_mirrors(&p.studio, sha, &links).await.unwrap_err().to_string()
        };
        assert!(error(&sha, &[M]).await.contains("Could not reach"));
        p.web.answer(|_| Ok(reply(200, Some(1001))));
        assert!(error(&sha, &[M]).await.contains("identical"));
        p.web.answer(|_| Ok(reply(404, None)));
        assert!(error(&sha, &[M]).await.contains("answered 404"));
        assert!(error(&sha, &["http://m.example/a"]).await.contains("https"));
        let many: Vec<String> = (0..9).map(|i| format!("https://m{i}.example/a")).collect();
        let many: Vec<&str> = many.iter().map(String::as_str).collect();
        assert!(error(&sha, &many).await.contains("At most 8"));
        assert!(error("nope", &[]).await.contains("SHA-256"));
        assert!(error(&"0".repeat(64), &[]).await.contains("not in seed.json"));
        assert!(p.songs()[0].mirrors.is_empty());
    }
}
