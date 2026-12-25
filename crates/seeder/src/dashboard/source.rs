//! Read a song's license from its source page, so that the publisher only pastes the link.
//!
//! It is strict on purpose: only licenses the catalog allows (rule 1), and only when the page leaves no
//! doubt. Otherwise the publisher picks one.
//!
//! The page is untrusted, and this machine can reach things the internet cannot. So only public https hosts
//! are fetched, checked again after every redirect, with limits on time and size. The request goes to the
//! very address that was checked, so a host cannot answer the check with one address and the request with
//! another (DNS rebinding), which the TypeScript version could not rule out.

use std::{
    collections::HashSet,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::LazyLock,
    time::Duration,
};

use async_trait::async_trait;
use futures_util::TryStreamExt;
use regex::Regex;
use serde::Serialize;
use swarmplay_core::http::{HttpClient, HttpRequest, HttpResponse};
use tokio::time::timeout;
use url::{Host, Url};

const TIME_LIMIT: Duration = Duration::from_secs(10);
const MAX_PAGE: usize = 1_000_000;
const MAX_REQUESTS: usize = 4;

// ---- the license ----

fn pattern(p: &str) -> Regex {
    Regex::new(&format!("(?i){p}")).expect("the patterns are constants")
}

static CC_LINK: LazyLock<Regex> = LazyLock::new(|| {
    pattern(r"https?://(?:www\.)?creativecommons\.org/((?:licenses|publicdomain)/[a-z-]+/[0-9.]+)")
});
static TAG: LazyLock<Regex> = LazyLock::new(|| pattern(r"<(?:a|link)\b[^>]*>"));
static REL_LICENSE: LazyLock<Regex> =
    LazyLock::new(|| pattern(r#"\brel\s*=\s*["']?[^"'>]*\blicense\b"#));
static HREF: LazyLock<Regex> = LazyLock::new(|| pattern(r#"\bhref\s*=\s*["']([^"']+)["']"#));

/// Every supported license linked in the text.
fn licenses_in(text: &str) -> HashSet<&'static str> {
    let name = |path: &str| match path.to_lowercase().as_str() {
        "licenses/by/4.0" => Some("CC-BY-4.0"),
        "licenses/by-sa/4.0" => Some("CC-BY-SA-4.0"),
        "licenses/by-nc/4.0" => Some("CC-BY-NC-4.0"),
        "licenses/by-nc-sa/4.0" => Some("CC-BY-NC-SA-4.0"),
        "publicdomain/zero/1.0" => Some("CC0"),
        "publicdomain/mark/1.0" => Some("public-domain"),
        _ => None,
    };
    CC_LINK.captures_iter(text).filter_map(|c| name(&c[1])).collect()
}

/// The license of a page: the first link marked `rel="license"`, or else the only license it links to.
pub fn detect_license(html: &str) -> Option<&'static str> {
    let marked = TAG
        .find_iter(html)
        .filter(|tag| REL_LICENSE.is_match(tag.as_str()))
        .filter_map(|tag| HREF.captures(tag.as_str()))
        .find_map(|href| licenses_in(&href[1]).into_iter().next());
    let mut all = licenses_in(html).into_iter();
    marked.or_else(|| all.next().filter(|_| all.next().is_none()))
}

// ---- the page ----

/// Whether an address is on the public internet, not this machine or its network.
pub fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, ..] = v4.octets();
            let shared = a == 100 && (64..128).contains(&b); // carrier-grade NAT, also Tailscale
            !(a == 0
                || a >= 224
                || shared
                || v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local())
        }
        IpAddr::V6(v6) => {
            let s = v6.segments();
            // IPv4 inside IPv6: mapped (::ffff:0:0/96), or NAT64 (64:ff9b::/96) on IPv6-only networks.
            if matches!(s[..6], [0, 0, 0, 0, 0, 0xffff] | [0x64, 0xff9b, 0, 0, 0, 0]) {
                let [a, b] = [s[6].to_be_bytes(), s[7].to_be_bytes()];
                return is_public(Ipv4Addr::new(a[0], a[1], b[0], b[1]).into());
            }
            s[0] & 0xe000 == 0x2000 // 2000::/3 holds every public address
        }
    }
}

/// The network a page is fetched from.
#[async_trait]
pub trait Pages: Send + Sync {
    async fn addresses(&self, host: &str) -> Vec<IpAddr>;
    /// One GET, without following redirects, sent to one of these addresses.
    async fn get(&self, url: &Url, at: &[IpAddr]) -> Result<HttpResponse, String>;
}

pub struct Internet;

#[async_trait]
impl Pages for Internet {
    async fn addresses(&self, host: &str) -> Vec<IpAddr> {
        let found = tokio::net::lookup_host((host, 443)).await;
        found.map(|all| all.map(|a| a.ip()).collect()).unwrap_or_default()
    }

    async fn get(&self, url: &Url, at: &[IpAddr]) -> Result<HttpResponse, String> {
        let at: Vec<SocketAddr> = at.iter().map(|ip| SocketAddr::new(*ip, 0)).collect();
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .resolve_to_addrs(url.host_str().unwrap_or_default(), &at)
            .user_agent("swarmplay-dashboard")
            .build()
            .map_err(|e| e.to_string())?;
        client.send(HttpRequest::new("GET", url.as_str()).header("accept", "text/html")).await
    }
}

/// The addresses to use for a page, or why it must not be fetched.
async fn check_public(url: &Url, web: &dyn Pages) -> Result<Vec<IpAddr>, String> {
    if url.scheme() != "https" {
        return Err("The source link must be https.".into());
    }
    let at = match url.host() {
        Some(Host::Ipv4(ip)) => vec![ip.into()],
        Some(Host::Ipv6(ip)) => vec![ip.into()],
        Some(Host::Domain(name)) => web.addresses(name).await,
        None => Vec::new(),
    };
    if at.is_empty() || !at.iter().all(|ip| is_public(*ip)) {
        return Err("That address is not a public website.".into());
    }
    Ok(at)
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct SourceLicense {
    pub license: Option<&'static str>,
    /// Why there is none, when that is worth saying.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

pub async fn license_from_source(source: &str, web: &dyn Pages) -> SourceLicense {
    let license = match timeout(TIME_LIMIT, read_page(source, web)).await {
        Ok(page) => page.map(|html| detect_license(&html)),
        Err(_) => Err("The page took too long to answer.".into()),
    };
    match license {
        Ok(license) => SourceLicense { license, note: None },
        Err(note) => SourceLicense { license: None, note: Some(note) },
    }
}

async fn read_page(source: &str, web: &dyn Pages) -> Result<String, String> {
    let mut url = Url::parse(source).map_err(|_| "That is not a link.")?;
    for _ in 0..MAX_REQUESTS {
        let at = check_public(&url, web).await?;
        let res = web.get(&url, &at).await.map_err(|e| format!("Could not read that page: {e}"))?;
        if (300..400).contains(&res.status)
            && let Some(to) = res.header("location")
        {
            url = url.join(to).map_err(|_| "The page redirects to a broken link.")?;
            continue;
        }
        if !res.ok() {
            return Err(format!("The page answered HTTP {}.", res.status));
        }
        let (mut body, mut html) = (res.body, Vec::new());
        while html.len() < MAX_PAGE
            && let Some(chunk) =
                body.try_next().await.map_err(|e| format!("The page broke off: {e}"))?
        {
            html.extend_from_slice(&chunk);
        }
        return Ok(String::from_utf8_lossy(&html).into_owned());
    }
    Err("Too many redirects.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn link(path: &str) -> String {
        format!("<a href=\"https://creativecommons.org/{path}/\">x</a>")
    }

    #[test]
    fn reads_every_supported_license() {
        for (path, license) in [
            ("licenses/by/4.0", "CC-BY-4.0"),
            ("licenses/by-sa/4.0", "CC-BY-SA-4.0"),
            ("licenses/by-nc/4.0", "CC-BY-NC-4.0"),
            ("licenses/by-nc-sa/4.0", "CC-BY-NC-SA-4.0"),
            ("publicdomain/zero/1.0", "CC0"),
            ("publicdomain/mark/1.0", "public-domain"),
        ] {
            assert_eq!(detect_license(&link(path)), Some(license));
        }
    }

    #[test]
    fn a_marked_link_wins_and_an_ambiguous_page_has_no_license() {
        let two = link("licenses/by/4.0") + &link("licenses/by-nc/4.0");
        assert_eq!(detect_license(&two), None);
        let zero = "<link rel='license' href='http://creativecommons.org/publicdomain/zero/1.0/'>";
        assert_eq!(detect_license(&(two + zero)), Some("CC0"));
    }

    #[test]
    fn rejects_other_licenses_and_versions() {
        for page in [&link("licenses/by/3.0"), &link("licenses/by-nd/4.0"), "All rights reserved"] {
            assert_eq!(detect_license(page), None, "{page}");
        }
    }

    #[test]
    fn knows_public_from_private_addresses() {
        for ip in [
            "10.1.2.3",
            "127.0.0.1",
            "169.254.1.1",
            "172.20.0.1",
            "192.168.0.9",
            "100.100.1.1",
            "0.0.0.0",
            "224.0.0.1",
            "::1",
            "::",
            "fd00::1",
            "fe80::1",
            "::ffff:10.0.0.1",
            "64:ff9b::a00:1",
        ] {
            assert!(!is_public(ip.parse().unwrap()), "{ip}");
        }
        for ip in ["93.184.216.34", "8.8.8.8", "2606:4700::1111", "64:ff9b::808:808"] {
            assert!(is_public(ip.parse().unwrap()), "{ip}");
        }
    }

    /// Pages by address. `private.example` is on the local network.
    struct Fake(Vec<(&'static str, u16, &'static str)>);

    #[async_trait]
    impl Pages for Fake {
        async fn addresses(&self, host: &str) -> Vec<IpAddr> {
            let ip = match host {
                "localhost" => [127, 0, 0, 1],
                "private.example" => [10, 0, 0, 5],
                _ => [93, 184, 216, 34],
            };
            vec![ip.into()]
        }

        async fn get(&self, url: &Url, _at: &[IpAddr]) -> Result<HttpResponse, String> {
            let page = self.0.iter().find(|(u, ..)| *u == url.as_str());
            let (_, status, body) = page.unwrap_or_else(|| panic!("{url} was fetched"));
            Ok(HttpResponse::new(*status, *body).with_header("location", body))
        }
    }

    async fn check(url: &str, pages: Vec<(&'static str, u16, &'static str)>) -> SourceLicense {
        license_from_source(url, &Fake(pages)).await
    }

    #[tokio::test]
    async fn follows_redirects_to_a_page_and_reads_its_license() {
        let page =
            "<a rel=\"license\" href=\"https://creativecommons.org/licenses/by-sa/4.0/\">x</a>";
        let pages =
            vec![("https://a.example/t", 302, "/song"), ("https://a.example/song", 200, page)];
        let found = check("https://a.example/t", pages).await;
        assert_eq!(found, SourceLicense { license: Some("CC-BY-SA-4.0"), note: None });
    }

    #[tokio::test]
    async fn never_fetches_an_address_that_is_not_public() {
        for (url, why) in [
            ("http://a.example/", "https"),
            ("https://localhost/", "public"),
            ("https://127.0.0.1/", "public"),
            ("https://[::1]/", "public"),
            ("https://2130706433/", "public"),
            ("https://private.example/", "public"),
            ("nonsense", "not a link"),
        ] {
            let note = check(url, vec![]).await.note.unwrap();
            assert!(note.contains(why), "{url}: {note}");
        }
        let redirect = vec![("https://a.example/", 302, "https://192.168.1.1/admin")];
        assert!(check("https://a.example/", redirect).await.note.unwrap().contains("public"));
    }

    #[tokio::test]
    async fn explains_errors_and_endless_redirects() {
        let missing = check("https://a.example/", vec![("https://a.example/", 404, "")]).await;
        assert!(missing.license.is_none() && missing.note.unwrap().contains("404"));
        let circle = check("https://a.example/", vec![("https://a.example/", 301, "/")]).await;
        assert!(circle.note.unwrap().contains("redirects"));
    }
}
