use std::{sync::Arc, time::Duration};

use bytes::Bytes;
use thiserror::Error;
use tokio::time::timeout;
use url::Url;

use super::sigv4::{Credentials, sign_request};
use crate::{
    cache::{Clock, system_clock},
    hash::sha256_hex,
    http::{HttpClient, HttpRequest, HttpResponse},
    js::encode_uri_component,
};

#[derive(Debug, Clone, PartialEq, Eq, Error)]
#[error("{message}")]
pub struct S3Error {
    pub message: String,
    /// `None` when there was no answer at all.
    pub status: Option<u16>,
    /// The S3 error code, such as `AccessDenied`.
    pub code: Option<String>,
}

#[derive(Clone)]
pub struct S3Config {
    /// Where the S3 API listens: a public https address, or `http://127.0.0.1:<port>`.
    pub endpoint: String,
    pub credentials: Credentials,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct S3Object {
    pub key: String,
    pub size: u64,
}

/// Path-style addresses (`<endpoint>/<bucket>/<key>`), which is what ButterDB serves. For the publisher
/// only: the key it holds must never reach a browser or phone (`CLAUDE.md` rule 3).
#[derive(Clone)]
pub struct S3Client {
    cfg: S3Config,
    http: Arc<dyn HttpClient>,
    pub clock: Clock,
    /// Uploads can go through Telegram, so this is long.
    pub time_limit: Duration,
}

impl S3Client {
    pub fn new(cfg: S3Config, http: Arc<dyn HttpClient>) -> Self {
        Self { cfg, http, clock: system_clock(), time_limit: Duration::from_secs(120) }
    }

    async fn send(
        &self,
        mut req: HttpRequest,
        bucket: &str,
        key: &str,
        query: &[(&str, &str)],
    ) -> Result<HttpResponse, S3Error> {
        let what = format!("{} {bucket}/{key}", req.method);
        let failed = |e: String| S3Error {
            message: format!("{what} failed: {e}"),
            status: None,
            code: None,
        };
        let key: Vec<String> = key.split('/').map(encode_uri_component).collect();
        let endpoint = self.cfg.endpoint.trim_end_matches('/');
        let url = format!("{endpoint}/{}/{}", encode_uri_component(bucket), key.join("/"));
        let mut url = Url::parse(&url).map_err(|e| failed(e.to_string()))?;
        if !query.is_empty() {
            url.query_pairs_mut().extend_pairs(query);
        }
        let headers: Vec<(&str, &str)> =
            req.headers.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
        let hash = sha256_hex(req.body.as_deref().unwrap_or_default());
        let now = (self.clock)();
        let mut signed =
            sign_request(req.method, &url, &headers, &hash, &self.cfg.credentials, now);
        signed.remove("host"); // the HTTP client sets it
        req.headers = signed.into_iter().collect();
        req.url = url.into();
        match timeout(self.time_limit, self.http.send(req)).await {
            Ok(Ok(res)) => Ok(res),
            Ok(Err(e)) => Err(failed(e)),
            Err(_) => Err(failed("timed out".into())),
        }
    }

    async fn error(what: String, res: HttpResponse) -> S3Error {
        let status = res.status;
        let body = res.text().await.unwrap_or_default();
        let code = tag("Code", &body).map(str::to_owned);
        let shown = code.as_ref().map(|c| format!(" {c}")).unwrap_or_default();
        S3Error { message: format!("{what}: HTTP {status}{shown}"), status: Some(status), code }
    }

    /// Size in bytes, or `None` if the object does not exist.
    pub async fn head_object(&self, bucket: &str, key: &str) -> Result<Option<u64>, S3Error> {
        let res = self.send(HttpRequest::new("HEAD", ""), bucket, key, &[]).await?;
        match res.status {
            404 => Ok(None),
            _ if res.ok() => Ok(Some(res.content_length().unwrap_or(0))),
            _ => Err(Self::error(format!("HEAD {bucket}/{key}"), res).await),
        }
    }

    pub async fn put_object(
        &self,
        bucket: &str,
        key: &str,
        body: Bytes,
        content_type: &str,
    ) -> Result<(), S3Error> {
        let mut req = HttpRequest::new("PUT", "").header("content-type", content_type);
        req.body = Some(body);
        let res = self.send(req, bucket, key, &[]).await?;
        if res.ok() { Ok(()) } else { Err(Self::error(format!("PUT {bucket}/{key}"), res).await) }
    }

    /// Deleting something that does not exist is fine.
    pub async fn delete_object(&self, bucket: &str, key: &str) -> Result<(), S3Error> {
        let res = self.send(HttpRequest::new("DELETE", ""), bucket, key, &[]).await?;
        if res.ok() || res.status == 404 {
            Ok(())
        } else {
            Err(Self::error(format!("DELETE {bucket}/{key}"), res).await)
        }
    }

    /// Every object in the bucket, following continuation tokens.
    pub async fn list_objects(&self, bucket: &str) -> Result<Vec<S3Object>, S3Error> {
        let mut out = Vec::new();
        let mut token: Option<String> = None;
        loop {
            let mut query = vec![("list-type", "2")];
            query.extend(token.as_deref().map(|t| ("continuation-token", t)));
            let res = self.send(HttpRequest::new("GET", ""), bucket, "", &query).await?;
            if !res.ok() {
                return Err(Self::error(format!("LIST {bucket}"), res).await);
            }
            let broken = |e| S3Error {
                message: format!("LIST {bucket} failed: {e}"),
                status: None,
                code: None,
            };
            let xml = res.text().await.map_err(broken)?;
            out.extend(objects(&xml));
            token = tag("NextContinuationToken", &xml).map(unescape_xml);
            if token.is_none() {
                return Ok(out);
            }
        }
    }
}

/// The text of the first `<name>` element. S3 answers are flat enough not to need an XML parser.
fn tag<'a>(name: &str, xml: &'a str) -> Option<&'a str> {
    let (_, rest) = xml.split_once(&format!("<{name}>"))?;
    rest.split_once(&format!("</{name}>")).map(|(text, _)| text)
}

fn objects(xml: &str) -> impl Iterator<Item = S3Object> {
    xml.split("<Contents>").skip(1).filter_map(|c| {
        let size = tag("Size", c).and_then(|s| s.parse().ok()).unwrap_or(0);
        Some(S3Object { key: unescape_xml(tag("Key", c)?), size })
    })
}

fn unescape_xml(s: &str) -> String {
    let s = s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"");
    s.replace("&apos;", "'").replace("&amp;", "&") // `&amp;` last, or `&amp;lt;` would turn into `<`
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use async_trait::async_trait;

    use super::*;

    type Answer = fn(&HttpRequest) -> Result<HttpResponse, String>;

    struct Fake {
        answer: Answer,
        seen: Mutex<Vec<HttpRequest>>,
    }

    #[async_trait]
    impl HttpClient for Fake {
        async fn send(&self, req: HttpRequest) -> Result<HttpResponse, String> {
            let answer = (self.answer)(&req);
            self.seen.lock().unwrap().push(req);
            answer
        }
    }

    fn client(answer: Answer) -> (S3Client, Arc<Fake>) {
        let fake = Arc::new(Fake { answer, seen: Mutex::default() });
        let credentials = Credentials {
            access_key_id: "k".into(),
            secret_access_key: "s".into(),
            region: "us-east-1".into(),
        };
        let cfg = S3Config { endpoint: "https://s3.example.test/".into(), credentials };
        (S3Client::new(cfg, fake.clone()), fake)
    }

    #[tokio::test]
    async fn head_gives_the_size_or_none_when_it_is_not_stored() {
        let (c, fake) = client(|r| {
            let found = r.url.ends_with("a.m4a");
            Ok(HttpResponse::new(if found { 200 } else { 404 }, "")
                .with_header("content-length", "42"))
        });
        assert_eq!(c.head_object("music", "a.m4a").await, Ok(Some(42)));
        assert_eq!(c.head_object("music", "b.m4a").await, Ok(None));
        assert_eq!(fake.seen.lock().unwrap()[0].url, "https://s3.example.test/music/a.m4a");
    }

    #[tokio::test]
    async fn put_sends_a_signed_request_with_the_body_and_type() {
        let (c, fake) = client(|_| Ok(HttpResponse::new(200, "")));
        c.put_object("music", "x y.m4a", Bytes::from_static(&[1, 2, 3]), "audio/mp4")
            .await
            .unwrap();
        let seen = fake.seen.lock().unwrap();
        let header =
            |name: &str| seen[0].headers.iter().find(|(k, _)| k == name).map(|h| h.1.as_str());
        assert_eq!(header("content-type"), Some("audio/mp4"));
        assert!(header("authorization").unwrap().starts_with("AWS4-HMAC-SHA256 Credential=k/"));
        assert_eq!(header("host"), None);
        assert_eq!(seen[0].body.as_deref(), Some(&[1, 2, 3][..]));
        assert!(seen[0].url.ends_with("/music/x%20y.m4a"));
    }

    #[tokio::test]
    async fn turns_an_s3_error_body_and_a_dead_network_into_typed_errors() {
        let (c, _) =
            client(|_| Ok(HttpResponse::new(403, "<Error><Code>AccessDenied</Code></Error>")));
        let e = c.put_object("music", "x", Bytes::new(), "a/b").await.unwrap_err();
        assert_eq!((e.status, e.code.as_deref()), (Some(403), Some("AccessDenied")));
        assert_eq!(e.to_string(), "PUT music/x: HTTP 403 AccessDenied");
        let (c, _) = client(|_| Err("connection refused".into()));
        let e = c.head_object("music", "x").await.unwrap_err();
        assert_eq!(e.to_string(), "HEAD music/x failed: connection refused");
    }

    #[tokio::test]
    async fn listing_follows_continuation_tokens_and_decodes_keys() {
        let (c, fake) = client(|r| {
            Ok(HttpResponse::new(
                200,
                if r.url.contains("continuation-token=T1") {
                    "<R><Contents><Key>b&amp;c.m4a</Key><Size>7</Size></Contents></R>"
                } else {
                    "<R><Contents><Key>a.m4a</Key><Size>5</Size></Contents>\
                     <NextContinuationToken>T1</NextContinuationToken></R>"
                },
            ))
        });
        let object = |key: &str, size| S3Object { key: key.into(), size };
        assert_eq!(
            c.list_objects("music").await.unwrap(),
            [object("a.m4a", 5), object("b&c.m4a", 7)]
        );
        assert_eq!(fake.seen.lock().unwrap()[0].url, "https://s3.example.test/music/?list-type=2");
    }
}
