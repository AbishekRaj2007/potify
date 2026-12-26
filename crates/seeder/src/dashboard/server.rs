//! `swarmplay dashboard`: the page and its small JSON API, on 127.0.0.1 only. See `guard.rs` for who may use
//! it. No key is ever sent to the page.

use std::{collections::HashSet, sync::Arc};

use anyhow::{Context, Result};
use axum::{
    Json, Router,
    body::{Body, Bytes, to_bytes},
    extract::{Query, Request, State},
    http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, header},
    middleware::{self, Next},
    response::{Html, IntoResponse, Response},
    routing::{get, post},
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use swarmplay_core::{
    licenses::ALLOWED_LICENSES,
    tags::{MAX_TAG_READ_BYTES, read_tags},
};
use tokio::{net::TcpListener, sync::Mutex};

use super::{
    Refused, Studio,
    actions::{NewSong, add_song, block_song},
    guard::{cookie_value, host_allowed, origin_allowed, token_ok},
    health::check_health,
    mirrors::set_mirrors,
    refuse,
    site_mirror::mirror_on_site,
    songs::{SongRow, join_songs},
    source::{Internet, license_from_source},
    source_check::check_sources,
};
use crate::{catalog_sign::read_blocked, files::read_json, random, seed_file::SeedFile};

const COOKIE: &str = "swarmplay_dash";
const MAX_UPLOAD: usize = 150 * 1024 * 1024;
const MAX_JSON: usize = 64 * 1024;
const PAGE: &str = include_str!("page.html");
const CSP: &str = "default-src 'self'; media-src https: blob:; style-src 'unsafe-inline'; \
                   script-src 'unsafe-inline'; connect-src 'self'";

struct App {
    studio: Studio,
    /// Held while a request changes the catalog, so two changes cannot overwrite each other.
    changes: Mutex<()>,
    token: String,
    port: u16,
}

type Shared = State<Arc<App>>;

/// An error as the page shows it: 400 for a refused request, 500 for anything unexpected.
struct Failure(anyhow::Error);

impl<E: Into<anyhow::Error>> From<E> for Failure {
    fn from(e: E) -> Self {
        Self(e.into())
    }
}

impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        let refused = self.0.is::<Refused>();
        let status =
            if refused { StatusCode::BAD_REQUEST } else { StatusCode::INTERNAL_SERVER_ERROR };
        error(status, &format!("{:#}", self.0))
    }
}

fn error(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({ "error": message }))).into_response()
}

type Answer<T> = Result<Json<T>, Failure>;

// ---- access ----

async fn guard(State(app): Shared, req: Request, next: Next) -> Response {
    let mut res = match refusal(&app, &req) {
        Some(res) => res,
        None => next.run(req).await,
    };
    let headers = res.headers_mut();
    for (name, value) in [
        (header::CACHE_CONTROL, "no-store"),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::CONTENT_SECURITY_POLICY, CSP),
        (header::REFERRER_POLICY, "no-referrer"),
    ] {
        headers.insert(name, HeaderValue::from_static(value));
    }
    res
}

/// The answer for a request that may not go further.
fn refusal(app: &App, req: &Request) -> Option<Response> {
    let text = |name: HeaderName| req.headers().get(name).and_then(|v| v.to_str().ok());
    if !host_allowed(text(header::HOST), app.port) {
        return Some(error(StatusCode::BAD_REQUEST, "bad host"));
    }
    if !origin_allowed(text(header::ORIGIN), app.port) {
        return Some(error(StatusCode::FORBIDDEN, "bad origin"));
    }
    // The first visit: the printed link has the token. Swap it for a cookie and drop it from the address.
    let query = req.uri().query().unwrap_or_default();
    let given = query.split('&').find_map(|p| p.strip_prefix("token="));
    if given.is_some() {
        if !token_ok(given, &app.token) {
            return Some(error(StatusCode::FORBIDDEN, "bad token"));
        }
        let cookie = format!("{COOKIE}={}; HttpOnly; SameSite=Strict; Path=/", app.token);
        let headers = [(header::LOCATION, "/".to_owned()), (header::SET_COOKIE, cookie)];
        return Some((StatusCode::FOUND, headers).into_response());
    }
    let cookie = text(header::COOKIE).and_then(|c| cookie_value(c, COOKIE));
    if !token_ok(cookie, &app.token) {
        let message = "Open the link printed in the terminal (it contains the token).";
        return Some((StatusCode::FORBIDDEN, message).into_response());
    }
    // A plain form on another site cannot send this header.
    if req.method() == Method::POST && !has_our_header(req.headers()) {
        return Some(error(StatusCode::FORBIDDEN, "missing header"));
    }
    None
}

fn has_our_header(headers: &HeaderMap) -> bool {
    headers.get("x-dashboard").is_some_and(|v| v == "1")
}

// ---- bodies ----

async fn upload(body: Body) -> Result<Bytes> {
    match to_bytes(body, MAX_UPLOAD).await {
        Ok(data) => Ok(data),
        Err(_) => refuse!("File too large for the dashboard (150 MB max)."),
    }
}

async fn json_body<T: DeserializeOwned>(body: Body) -> Result<T> {
    let data = to_bytes(body, MAX_JSON).await.context("the request is too large")?;
    match serde_json::from_slice(&data) {
        Ok(v) => Ok(v),
        Err(e) => refuse!("Not a valid request: {e}"),
    }
}

// ---- screens ----

async fn page() -> Html<String> {
    let options: String =
        ALLOWED_LICENSES.iter().map(|l| format!("<option>{l}</option>")).collect();
    Html(PAGE.replace("<!--LICENSES-->", &options))
}

async fn songs(State(app): Shared) -> Answer<Vec<SongRow>> {
    let Studio { cfg, store, s3, .. } = &app.studio;
    let signed: Value = read_json(&cfg.catalog_out_dir.join("default.json")).unwrap_or_default();
    let listed = signed["manifest"]["tracks"].as_array().into_iter().flatten();
    let in_catalog: HashSet<String> =
        listed.filter_map(|t| t["sha256"].as_str().map(str::to_owned)).collect();
    let blocked: HashSet<String> = read_blocked(cfg)?.into_iter().collect();
    let objects = s3.list_objects(&store.bucket).await?;
    let seed = SeedFile::read_or_new(&cfg.seed_json)?.tracks;
    Ok(Json(join_songs(&objects, &seed, &in_catalog, &blocked, &store.public_base())))
}

async fn sources(State(app): Shared) -> Answer<impl Serialize> {
    let seed = SeedFile::read_or_new(&app.studio.cfg.seed_json)?;
    Ok(Json(check_sources(app.studio.http.clone(), &seed.tracks).await))
}

async fn health(State(app): Shared) -> Answer<impl Serialize> {
    Ok(Json(check_health(&app.studio).await))
}

/// Read the file's own tags to fill in the form. Nothing is stored.
async fn probe(body: Body) -> Answer<impl Serialize> {
    let data = upload(body).await?;
    let head = &data[..data.len().min(MAX_TAG_READ_BYTES)];
    let tail = &data[data.len().saturating_sub(MAX_TAG_READ_BYTES).max(head.len())..];
    Ok(Json(read_tags(head, tail)))
}

async fn source(body: Body) -> Answer<impl Serialize> {
    #[derive(Deserialize)]
    struct Input {
        url: String,
    }
    let input: Input = json_body(body).await?;
    Ok(Json(license_from_source(&input.url, &Internet).await))
}

// ---- changes ----

async fn add(
    State(app): Shared,
    Query(q): Query<Vec<(String, String)>>,
    body: Body,
) -> Answer<impl Serialize> {
    let text =
        |name: &str| q.iter().find(|(k, _)| k == name).map(|(_, v)| v.clone()).unwrap_or_default();
    // An empty or broken number becomes 0, which the checks refuse.
    let number = |name: &str| text(name).parse().unwrap_or(0.0);
    let song = NewSong {
        file_name: text("fileName"),
        title: text("title"),
        artist: text("artist"),
        album: text("album"),
        duration_s: number("durationS"),
        bitrate_kbps: number("bitrateKbps"),
        license: text("license"),
        license_url: text("licenseUrl"),
        source_url: text("sourceUrl"),
        own_work: text("ownWork") == "1",
    };
    let data = upload(body).await?;
    let _changing = app.changes.lock().await;
    Ok(Json(add_song(&app.studio, &song, &data).await?))
}

/// What the page sends for one song.
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct SongRequest {
    sha256: String,
    mirrors: Vec<String>,
    delete_from_bucket: bool,
}

async fn mirrors(State(app): Shared, body: Body) -> Answer<Value> {
    let r: SongRequest = json_body(body).await?;
    let _changing = app.changes.lock().await;
    let mirrors = set_mirrors(&app.studio, &r.sha256, &r.mirrors).await?;
    Ok(Json(json!({ "mirrors": mirrors })))
}

async fn site_mirror(State(app): Shared, body: Body) -> Answer<impl Serialize> {
    let r: SongRequest = json_body(body).await?;
    let _changing = app.changes.lock().await;
    Ok(Json(mirror_on_site(&app.studio, &r.sha256)?))
}

async fn block(State(app): Shared, body: Body) -> Answer<impl Serialize> {
    let r: SongRequest = json_body(body).await?;
    let _changing = app.changes.lock().await;
    Ok(Json(block_song(&app.studio, &r.sha256, r.delete_from_bucket).await?))
}

fn router(app: App) -> Router {
    let app = Arc::new(app);
    Router::new()
        .route("/", get(page))
        .route("/api/songs", get(songs))
        .route("/api/sources", get(sources))
        .route("/api/health", get(health))
        .route("/api/probe", post(probe))
        .route("/api/source", post(source))
        .route("/api/add", post(add))
        .route("/api/mirrors", post(mirrors))
        .route("/api/site-mirror", post(site_mirror))
        .route("/api/block", post(block))
        .fallback(async || error(StatusCode::NOT_FOUND, "not found"))
        .layer(middleware::from_fn_with_state(app.clone(), guard))
        .with_state(app)
}

/// Start the dashboard in the background. Returns the link that opens it, which holds the token.
pub async fn start_dashboard(studio: Studio, port: u16) -> Result<String> {
    let listener = TcpListener::bind(("127.0.0.1", port)).await.with_context(|| {
        format!("cannot use port {port}: is the dashboard already running? (DASHBOARD_PORT picks another)")
    })?;
    let port = listener.local_addr()?.port();
    let token = random::token();
    let url = format!("http://127.0.0.1:{port}/?token={token}");
    let app = App { studio, changes: Mutex::default(), token, port };
    tokio::spawn(async move { axum::serve(listener, router(app)).await });
    Ok(url)
}

#[cfg(test)]
mod tests;
