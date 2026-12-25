//! Does every link of every song answer, with the right size, and how fast? A song with fewer than two
//! working links is one outage away from being unplayable for new listeners.

use std::{
    sync::Arc,
    time::{Duration, Instant},
};

use futures_util::{StreamExt, stream};
use serde::Serialize;
use swarmplay_core::http::{HttpClient, HttpRequest};
use tokio::time::timeout;

use crate::seed_file::SeedTrack;

const TIME_LIMIT: Duration = Duration::from_secs(8);
const AT_ONCE: usize = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Primary,
    Mirror,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceResult {
    pub url: String,
    pub role: Role,
    pub ok: bool,
    pub ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
}

/// How exposed a song is, from how many of its links work.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum SongRisk {
    Unplayable,
    SingleSource,
    Ok,
}

#[derive(Debug, Serialize)]
pub struct SongSources {
    pub title: String,
    pub artist: String,
    pub sha256: Option<String>,
    pub sources: Vec<SourceResult>,
    pub working: usize,
    pub risk: SongRisk,
}

/// What is wrong with a link, or `None` if it answers 2xx with the expected size (or without one).
async fn problem(http: &dyn HttpClient, url: &str, size: Option<u64>) -> Option<String> {
    let res = match timeout(TIME_LIMIT, http.send(HttpRequest::new("HEAD", url))).await {
        Err(_) => return Some("timed out".into()),
        Ok(Err(_)) => return Some("not reachable".into()),
        Ok(Ok(res)) => res,
    };
    if !res.ok() {
        return Some(format!("HTTP {}", res.status));
    }
    let len = res.content_length().filter(|n| *n > 0)?;
    size.filter(|size| *size != len).map(|size| format!("size {len} B, catalog says {size} B"))
}

/// Check all links, a few at a time. The most exposed songs come first.
pub async fn check_sources(http: Arc<dyn HttpClient>, tracks: &[SeedTrack]) -> Vec<SongSources> {
    let jobs = tracks.iter().enumerate().flat_map(|(song, t)| {
        t.web_seed_urls().into_iter().map(move |url| {
            let primary = t.web_seed_url.as_ref() == Some(&url);
            (song, url, if primary { Role::Primary } else { Role::Mirror }, t.size_bytes)
        })
    });
    let check = |(song, url, role, size): (usize, String, Role, Option<u64>)| {
        let http = http.clone();
        async move {
            let start = Instant::now();
            let problem = problem(&*http, &url, size).await;
            let ms = start.elapsed().as_millis() as u64;
            (song, SourceResult { url, role, ok: problem.is_none(), ms, problem })
        }
    };
    let jobs: Vec<_> = jobs.map(check).collect();
    let results: Vec<_> = stream::iter(jobs).buffered(AT_ONCE).collect().await;

    let mut songs: Vec<SongSources> = tracks
        .iter()
        .enumerate()
        .map(|(song, t)| {
            let sources: Vec<SourceResult> =
                results.iter().filter(|(s, _)| *s == song).map(|(_, r)| r.clone()).collect();
            let working = sources.iter().filter(|s| s.ok).count();
            let risk = match working {
                0 => SongRisk::Unplayable,
                1 => SongRisk::SingleSource,
                _ => SongRisk::Ok,
            };
            let (title, artist, sha256) = (t.title.clone(), t.artist.clone(), t.sha256.clone());
            SongSources { title, artist, sha256, sources, working, risk }
        })
        .collect();
    songs.sort_by_key(|s| s.working);
    songs
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};

    use async_trait::async_trait;
    use swarmplay_core::http::HttpResponse;

    use super::*;
    use crate::dashboard::testing::{reply, track};

    /// Answers by address, and counts how many requests run at the same time.
    #[derive(Default)]
    struct Net {
        now: AtomicUsize,
        peak: AtomicUsize,
    }

    #[async_trait]
    impl HttpClient for Net {
        async fn send(&self, req: HttpRequest) -> Result<HttpResponse, String> {
            self.peak.fetch_max(self.now.fetch_add(1, SeqCst) + 1, SeqCst);
            tokio::time::sleep(Duration::from_millis(5)).await;
            self.now.fetch_sub(1, SeqCst);
            Ok(match req.url.rsplit('/').next().unwrap() {
                "ok" => reply(200, Some(1000)),
                "unsized" => reply(200, None),
                "wrong" => reply(200, Some(999)),
                "gone" => reply(404, None),
                "slow" => std::future::pending().await,
                _ => return Err("connection refused".into()),
            })
        }
    }

    fn song(title: &str, links: &[&str]) -> SeedTrack {
        let mut links = links.iter().map(|l| format!("https://{title}.example/{l}"));
        let web_seed_url = links.next();
        let (title, mirrors) = (title.into(), links.collect());
        SeedTrack { title, web_seed_url, mirrors, size_bytes: Some(1000), ..track() }
    }

    #[tokio::test(start_paused = true)]
    async fn says_what_is_wrong_with_each_link_and_sorts_by_exposure() {
        let songs = [
            song("safe", &["ok", "unsized"]),
            song("fragile", &["down", "ok"]),
            song("lost", &["wrong", "gone", "slow"]),
        ];
        let out = check_sources(Arc::new(Net::default()), &songs).await;
        let summary: Vec<_> = out.iter().map(|s| (s.title.as_str(), s.working, s.risk)).collect();
        use SongRisk::*;
        assert_eq!(
            summary,
            [("lost", 0, Unplayable), ("fragile", 1, SingleSource), ("safe", 2, Ok)]
        );
        let problems: Vec<_> = out[0].sources.iter().filter_map(|s| s.problem.as_deref()).collect();
        assert_eq!(problems, ["size 999 B, catalog says 1000 B", "HTTP 404", "timed out"]);
        assert_eq!(out[1].sources[0].problem.as_deref(), Some("not reachable"));
        assert_eq!([out[1].sources[0].role, out[1].sources[1].role], [Role::Primary, Role::Mirror]);
    }

    #[tokio::test]
    async fn checks_only_a_few_links_at_once() {
        let songs: Vec<_> = (0..6).map(|i| song(&format!("s{i}"), &["ok", "unsized"])).collect();
        let net = Arc::new(Net::default());
        check_sources(net.clone(), &songs).await;
        assert_eq!(net.peak.load(SeqCst), AT_ONCE);
    }
}
