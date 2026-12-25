use std::{sync::Arc, time::Duration};

use serde::Deserialize;
use serde_json::{Value, json};
use thiserror::Error;
use tokio::time::timeout;

use super::sign::{ButterRequest, canonical_query, object_path, sign_butter_request};
use crate::{
    cache::{Clock, system_clock},
    http::{HttpClient, HttpRequest},
    js::encode_uri_component,
};

#[derive(Debug, Clone, PartialEq, Eq, Error)]
#[error("{message}")]
pub struct GatewayError {
    pub message: String,
    /// `None` when there was no usable answer.
    pub status: Option<u16>,
    pub code: Option<String>,
    /// How long to wait before trying again, when the gateway says so (Telegram may still be connecting).
    pub retry_after: Option<Duration>,
}

#[derive(Clone)]
pub struct GatewayConfig {
    /// Where this machine reaches the gateway, such as `http://127.0.0.1:8787`.
    pub base_url: String,
    pub key_id: String,
    pub secret: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayObject {
    pub key: String,
    pub size: u64,
    pub etag: String,
    pub content_type: String,
}

/// Public link of an object in a public-read bucket, which the catalog lists as a web seed.
pub fn public_object_url(public_url: &str, bucket: &str, key: &str) -> String {
    format!("{}{}", public_url.trim_end_matches('/'), object_path(bucket, key))
}

#[derive(Clone)]
pub struct GatewayClient {
    cfg: GatewayConfig,
    http: Arc<dyn HttpClient>,
    pub clock: Clock,
    pub time_limit: Duration,
}

impl GatewayClient {
    pub fn new(cfg: GatewayConfig, http: Arc<dyn HttpClient>) -> Self {
        Self { cfg, http, clock: system_clock(), time_limit: Duration::from_secs(120) }
    }

    async fn send(
        &self,
        method: &'static str,
        path: &str,
        query: &[(&str, &str)],
        body: Option<Value>,
    ) -> Result<Value, GatewayError> {
        let failed = |e: String| GatewayError {
            message: format!("{method} {path} failed: {e}"),
            status: None,
            code: None,
            retry_after: None,
        };
        let query = canonical_query(query);
        let body = body.map(|b| b.to_string());
        let request = ButterRequest {
            method,
            path,
            query: &query,
            body: body.as_deref().unwrap_or_default().as_bytes(),
            content_type: body.as_ref().map(|_| "application/json"),
            idempotency_key: None,
        };
        let headers =
            sign_butter_request(&request, &self.cfg.key_id, &self.cfg.secret, (self.clock)());
        let mark = if query.is_empty() { "" } else { "?" };
        let url = format!("{}{path}{mark}{query}", self.cfg.base_url.trim_end_matches('/'));
        let req = HttpRequest { method, url, headers, body: body.map(Into::into) };
        let answer = async {
            let res = self.http.send(req).await?;
            Ok::<_, String>((res.status, res.ok(), res.text().await?))
        };
        let (status, ok, text) = match timeout(self.time_limit, answer).await {
            Ok(r) => r.map_err(failed)?,
            Err(_) => return Err(failed("timed out".into())),
        };
        if ok && text.is_empty() {
            return Ok(Value::Null);
        }
        let json: Result<Value, _> = serde_json::from_str(&text);
        if ok {
            return json.map_err(|e| failed(e.to_string()));
        }
        // An error page that is not JSON leaves only the status.
        let error = json.unwrap_or_default()["error"].take();
        let code = error["code"].as_str().map(str::to_owned);
        let shown = code.as_ref().map(|c| format!(" {c}")).unwrap_or_default();
        Err(GatewayError {
            message: format!("{method} {path}: HTTP {status}{shown}"),
            status: Some(status),
            code,
            retry_after: error["retryAfter"]
                .as_f64()
                .filter(|s| *s > 0.0)
                .and_then(|s| Duration::try_from_secs_f64(s).ok()),
        })
    }

    /// Every object in the bucket, following continuation tokens.
    pub async fn list_objects(&self, bucket: &str) -> Result<Vec<GatewayObject>, GatewayError> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Page {
            #[serde(default)]
            contents: Vec<GatewayObject>,
            #[serde(default)]
            is_truncated: bool,
            next_continuation_token: Option<String>,
        }
        let path = format!("/v1/buckets/{}/objects", encode_uri_component(bucket));
        let mut out = Vec::new();
        let mut token: Option<String> = None;
        loop {
            let query: Vec<_> =
                token.as_deref().map(|t| ("continuationToken", t)).into_iter().collect();
            let page = self.send("GET", &path, &query, None).await?;
            let page: Page = serde_json::from_value(page).map_err(|e| GatewayError {
                message: format!("GET {path} gave an unexpected answer: {e}"),
                status: None,
                code: None,
                retry_after: None,
            })?;
            out.extend(page.contents);
            token = page.next_continuation_token.filter(|_| page.is_truncated);
            if token.is_none() {
                return Ok(out);
            }
        }
    }

    /// Change an object's stored content type: a copy onto the same key with new metadata. The gateway reuses
    /// the stored file, so nothing is uploaded again. Returns the new version's ETag.
    pub async fn set_content_type(
        &self,
        bucket: &str,
        key: &str,
        content_type: &str,
    ) -> Result<Option<String>, GatewayError> {
        let path = format!("/v1/buckets/{}/copy", encode_uri_component(bucket));
        let body = json!({
            "key": key,
            "source": { "bucket": bucket, "key": key },
            "metadataDirective": "REPLACE",
            "contentType": content_type,
        });
        let answer = self.send("POST", &path, &[], Some(body)).await?;
        Ok(answer["etag"].as_str().map(str::to_owned))
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use async_trait::async_trait;

    use super::*;
    use crate::http::HttpResponse;

    struct Fake {
        answer: fn(&HttpRequest) -> HttpResponse,
        seen: Mutex<Vec<HttpRequest>>,
    }

    #[async_trait]
    impl HttpClient for Fake {
        async fn send(&self, req: HttpRequest) -> Result<HttpResponse, String> {
            let answer = (self.answer)(&req);
            self.seen.lock().unwrap().push(req);
            Ok(answer)
        }
    }

    fn client(answer: fn(&HttpRequest) -> HttpResponse) -> (GatewayClient, Arc<Fake>) {
        let fake = Arc::new(Fake { answer, seen: Mutex::default() });
        let cfg = GatewayConfig {
            base_url: "http://127.0.0.1:8787/".into(),
            key_id: "K".into(),
            secret: "s".into(),
        };
        (GatewayClient::new(cfg, fake.clone()), fake)
    }

    #[tokio::test]
    async fn lists_every_page_with_signed_requests() {
        let (c, fake) = client(|r| {
            let last = r.url.contains("continuationToken");
            let key = if last { "b.flac" } else { "a.flac" };
            let object =
                json!({ "key": key, "size": 5, "etag": "\"e\"", "contentType": "audio/x-flac" });
            let page = json!({ "contents": [object], "isTruncated": !last, "nextContinuationToken": "T1" });
            HttpResponse::new(200, page.to_string())
        });
        let keys: Vec<_> =
            c.list_objects("songs").await.unwrap().into_iter().map(|o| o.key).collect();
        assert_eq!(keys, ["a.flac", "b.flac"]);
        let seen = fake.seen.lock().unwrap();
        assert_eq!(
            seen[1].url,
            "http://127.0.0.1:8787/v1/buckets/songs/objects?continuationToken=T1"
        );
        assert!(seen.iter().all(|r| r.headers.iter().any(|(k, _)| k == "authorization")));
    }

    #[tokio::test]
    async fn relabels_a_content_type_with_a_replace_copy() {
        let (c, fake) = client(|_| HttpResponse::new(200, r#"{"etag":"new"}"#));
        let etag = c.set_content_type("songs", "x.flac", "audio/flac").await.unwrap();
        assert_eq!(etag.as_deref(), Some("new"));
        let sent: Value =
            serde_json::from_slice(fake.seen.lock().unwrap()[0].body.as_ref().unwrap()).unwrap();
        let want = json!({
            "key": "x.flac", "source": { "bucket": "songs", "key": "x.flac" },
            "metadataDirective": "REPLACE", "contentType": "audio/flac",
        });
        assert_eq!(sent, want);
    }

    #[tokio::test]
    async fn turns_an_error_body_into_a_typed_error() {
        let (c, _) = client(|_| {
            let body = r#"{"error":{"code":"TelegramUnavailable","retryAfter":10}}"#;
            HttpResponse::new(503, body)
        });
        let e = c.list_objects("songs").await.unwrap_err();
        assert_eq!((e.status, e.retry_after), (Some(503), Some(Duration::from_secs(10))));
        assert_eq!(e.to_string(), "GET /v1/buckets/songs/objects: HTTP 503 TelegramUnavailable");
        let (c, _) = client(|_| HttpResponse::new(502, "<html>bad gateway</html>"));
        let e = c.list_objects("songs").await.unwrap_err();
        assert_eq!((e.status, e.code, e.retry_after), (Some(502), None, None));
    }

    #[test]
    fn builds_the_public_link_of_an_object() {
        assert_eq!(
            public_object_url("https://h:8443/", "songs", "a (1).flac"),
            "https://h:8443/v1/buckets/songs/objects/a%20%281%29.flac"
        );
    }
}
