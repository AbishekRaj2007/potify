//! The dashboard over a real socket, with a fake song store.

use reqwest::{Client, RequestBuilder, Response, StatusCode, redirect::Policy};
use serde_json::{Value, json};

use super::start_dashboard;
use crate::dashboard::testing::{Project, m4a};

struct Dashboard {
    http: Client,
    base: String,
    token: String,
}

impl Dashboard {
    async fn start(p: Project) -> (Self, tempfile::TempDir) {
        let url = start_dashboard(p.studio, 0).await.unwrap();
        let (base, token) = url.split_once("/?token=").unwrap();
        let http = Client::builder().no_proxy().redirect(Policy::none()).build().unwrap();
        (Self { http, base: base.into(), token: token.into() }, p.dir)
    }

    fn get(&self, path: &str) -> RequestBuilder {
        self.http.get(format!("{}{path}", self.base)).header("cookie", self.cookie())
    }

    fn post(&self, path: &str) -> RequestBuilder {
        let url = format!("{}{path}", self.base);
        self.http.post(url).header("cookie", self.cookie()).header("x-dashboard", "1")
    }

    fn cookie(&self) -> String {
        format!("swarmplay_dash={}", self.token)
    }
}

async fn body(res: Response) -> Value {
    serde_json::from_str(&res.text().await.unwrap()).unwrap()
}

#[tokio::test]
async fn only_the_holder_of_the_link_gets_in() {
    let (d, _dir) = Dashboard::start(Project::new()).await;
    let status = async |r: RequestBuilder| r.send().await.unwrap().status();
    let plain = |path: &str| d.http.get(format!("{}{path}", d.base));
    assert_eq!(status(plain("/")).await, StatusCode::FORBIDDEN);
    assert_eq!(status(plain("/api/songs")).await, StatusCode::FORBIDDEN);
    assert_eq!(status(plain("/?token=guess")).await, StatusCode::FORBIDDEN);
    assert_eq!(status(d.get("/").header("host", "evil.example")).await, StatusCode::BAD_REQUEST);
    assert_eq!(
        status(d.get("/").header("origin", "https://evil.example")).await,
        StatusCode::FORBIDDEN
    );
    // A change needs our header too.
    let form = d.http.post(format!("{}/api/block", d.base)).header("cookie", d.cookie());
    assert_eq!(status(form).await, StatusCode::FORBIDDEN);

    let first = plain(&format!("/?token={}", d.token)).send().await.unwrap();
    assert_eq!(
        (first.status(), &first.headers()["location"]),
        (StatusCode::FOUND, &"/".parse().unwrap())
    );
    let cookie = first.headers()["set-cookie"].to_str().unwrap();
    assert!(cookie.contains(&d.token) && cookie.contains("HttpOnly; SameSite=Strict"));

    let page = d.get("/").send().await.unwrap();
    assert!(
        page.headers()["content-security-policy"].to_str().unwrap().contains("default-src 'self'")
    );
    let html = page.text().await.unwrap();
    assert!(html.contains("<option>CC-BY-4.0</option>") && !html.contains(&d.token));
    assert_eq!(status(d.get("/nope")).await, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_song_goes_from_upload_to_takedown() {
    let (d, _dir) = Dashboard::start(Project::new()).await;
    let query = "fileName=a.m4a&title=T%20%26%20U&artist=Me&album=&durationS=30&bitrateKbps=128\
                 &license=CC0&licenseUrl=&sourceUrl=&ownWork=";
    let add = async |own: &str| {
        let request = d.post(&format!("/api/add?{query}{own}")).body(m4a("song"));
        request.send().await.unwrap()
    };
    let refused = add("0").await;
    assert_eq!(refused.status(), StatusCode::BAD_REQUEST);
    assert!(body(refused).await["error"].as_str().unwrap().contains("own work"));
    let added = body(add("1").await).await;
    assert_eq!((&added["slug"], &added["uploaded"]), (&json!("me-t-u"), &json!(true)));

    let songs = body(d.get("/api/songs").send().await.unwrap()).await;
    assert_eq!((&songs[0]["title"], &songs[0]["state"]), (&json!("T & U"), &json!("published")));
    let sources = body(d.get("/api/sources").send().await.unwrap()).await;
    assert_eq!(sources[0]["risk"], "unplayable", "the fake internet has no such host");
    let health = body(d.get("/api/health").send().await.unwrap()).await;
    assert_eq!((&health["objects"], &health["catalog"]["tracks"]), (&json!(2), &json!(1)));

    let request = json!({ "sha256": added["sha256"], "deleteFromBucket": true }).to_string();
    let gone = body(d.post("/api/block").body(request).send().await.unwrap()).await;
    assert_eq!(gone["deleted"].as_array().unwrap().len(), 2);
    let songs = body(d.get("/api/songs").send().await.unwrap()).await;
    assert_eq!(songs[0]["state"], "blocked");
}

#[tokio::test]
async fn reads_tags_and_explains_bad_requests() {
    let (d, _dir) = Dashboard::start(Project::new()).await;
    let mut id3 = b"ID3\x03\0\0\0\0\0\x0fTIT2\0\0\0\x05\0\0\0Song".to_vec();
    id3.extend([0; 32]);
    let tags = body(d.post("/api/probe").body(id3).send().await.unwrap()).await;
    assert_eq!(tags, json!({ "title": "Song" }));
    let local = json!({ "url": "https://127.0.0.1/" }).to_string();
    let source = body(d.post("/api/source").body(local).send().await.unwrap()).await;
    assert!(source["license"].is_null() && source["note"].as_str().unwrap().contains("public"));
    let broken = d.post("/api/mirrors").body("{").send().await.unwrap();
    assert_eq!(broken.status(), StatusCode::BAD_REQUEST);
}
