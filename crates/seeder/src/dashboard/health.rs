//! The Health screen: is the store up, can listeners reach it, does it allow the web app, how much it holds.

use std::{path::Path, time::Duration};

use serde::Serialize;
use serde_json::Value;
use swarmplay_core::http::{HttpClient, HttpRequest, HttpResponse};
use tokio::time::timeout;

use super::Studio;
use crate::files::read_json;

const TIME_LIMIT: Duration = Duration::from_secs(10);
const WEB_ORIGIN: &str = "http://localhost:3100";

#[derive(Debug, Default, Serialize)]
pub struct Reach {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Cors {
    pub ok: bool,
    pub origin: &'static str,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogInfo {
    pub tracks: usize,
    pub blocked: usize,
    pub seq: Value,
    pub updated_at: Value,
}

#[derive(Debug, Serialize)]
pub struct Health {
    pub bucket: String,
    pub local: Reach,
    pub public: Reach,
    pub cors: Cors,
    pub objects: usize,
    pub bytes: u64,
    pub catalog: Option<CatalogInfo>,
}

/// Any answer from the store itself, even 403, proves that the address reaches it. 502 to 504 come from the
/// tunnel in front of it.
pub fn reached(status: u16) -> bool {
    !(502..=504).contains(&status)
}

async fn ask(http: &dyn HttpClient, req: HttpRequest) -> Result<HttpResponse, String> {
    timeout(TIME_LIMIT, http.send(req)).await.unwrap_or(Err("timed out".into()))
}

fn catalog_info(file: &Path) -> Option<CatalogInfo> {
    let mut signed: Value = read_json(file).ok()?;
    let m = signed["manifest"].as_object_mut()?;
    let count = |v: &Value| v.as_array().map_or(0, Vec::len);
    Some(CatalogInfo {
        tracks: count(&m["tracks"]),
        blocked: m.get("blocked").map_or(0, count),
        seq: m["seq"].take(),
        updated_at: m["updatedAt"].take(),
    })
}

pub async fn check_health(studio: &Studio) -> Health {
    let store = &studio.store;
    let (objects, local) = match studio.s3.list_objects(&store.bucket).await {
        Ok(objects) => (objects, Reach { ok: true, ..Reach::default() }),
        Err(e) => (Vec::new(), Reach { error: Some(e.to_string()), ..Reach::default() }),
    };
    let probe = format!("{}/health-probe", store.public_base());
    let public = match ask(&*studio.http, HttpRequest::new("HEAD", &probe)).await {
        Ok(r) => Reach { ok: reached(r.status), status: Some(r.status), error: None },
        Err(e) => Reach { error: Some(e), ..Reach::default() },
    };
    // The question a browser asks before the web app may read a song.
    let preflight = HttpRequest::new("OPTIONS", &probe)
        .header("origin", WEB_ORIGIN)
        .header("access-control-request-method", "GET");
    let allowed = ask(&*studio.http, preflight)
        .await
        .is_ok_and(|r| matches!(r.header("access-control-allow-origin"), Some("*" | WEB_ORIGIN)));
    Health {
        bucket: store.bucket.clone(),
        local,
        public,
        cors: Cors { ok: allowed, origin: WEB_ORIGIN },
        objects: objects.len(),
        bytes: objects.iter().map(|o| o.size).sum(),
        catalog: catalog_info(&studio.cfg.catalog_out_dir.join("default.json")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        catalog_sign::sign_catalog,
        dashboard::testing::{Project, reply},
    };

    #[tokio::test]
    async fn reports_the_store_its_public_address_and_the_catalog() {
        let p = Project::new();
        p.web.put("a", b"12345");
        p.web.answer(|req| {
            let cors = req.method == "OPTIONS";
            let res = reply(if cors { 200 } else { 403 }, None);
            Ok(if cors { res.with_header("access-control-allow-origin", WEB_ORIGIN) } else { res })
        });
        let h = check_health(&p.studio).await;
        assert!(h.local.ok && h.public.ok && h.cors.ok && h.catalog.is_none());
        assert_eq!((h.public.status, h.objects, h.bytes), (Some(403), 1, 5));
        sign_catalog(&p.studio.cfg).unwrap();
        let catalog = check_health(&p.studio).await.catalog.unwrap();
        assert!(catalog.seq.is_u64() && catalog.updated_at.is_string());
    }

    #[tokio::test]
    async fn a_dead_tunnel_is_not_reachable() {
        let p = Project::new();
        let h = check_health(&p.studio).await;
        assert!(!h.public.ok && !h.cors.ok);
        assert_eq!(h.public.error.as_deref(), Some("no such host"));
        p.web.answer(|_| Ok(reply(502, None)));
        assert!(!check_health(&p.studio).await.public.ok);
    }
}
