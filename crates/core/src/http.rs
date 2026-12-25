//! The one HTTP interface the core uses. `reqwest` implements it; tests pass a fake network.

use async_trait::async_trait;
use bytes::{Bytes, BytesMut};
use futures_util::{StreamExt, TryStreamExt, stream::BoxStream};

#[derive(Debug, Clone, Default)]
pub struct HttpRequest {
    /// `GET`, `HEAD`, `PUT` ...
    pub method: &'static str,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<Bytes>,
}

impl HttpRequest {
    pub fn new(method: &'static str, url: impl Into<String>) -> Self {
        Self { method, url: url.into(), ..Self::default() }
    }

    pub fn header(mut self, name: &str, value: impl Into<String>) -> Self {
        self.headers.push((name.to_owned(), value.into()));
        self
    }
}

pub struct HttpResponse {
    pub status: u16,
    /// Names are lower case.
    pub headers: Vec<(String, String)>,
    /// The body in chunks as they arrive. An error means the connection broke mid-way.
    pub body: BoxStream<'static, Result<Bytes, String>>,
}

impl HttpResponse {
    /// A response with a body already in memory.
    pub fn new(status: u16, body: impl Into<Bytes>) -> Self {
        let chunk: Bytes = body.into();
        let body = futures_util::stream::once(async { Ok(chunk) }).boxed();
        Self { status, headers: Vec::new(), body }
    }

    pub fn with_header(mut self, name: &str, value: &str) -> Self {
        self.headers.push((name.to_lowercase(), value.to_owned()));
        self
    }

    pub fn ok(&self) -> bool {
        (200..300).contains(&self.status)
    }

    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }

    pub fn content_length(&self) -> Option<u64> {
        self.header("content-length")?.parse().ok()
    }

    pub async fn bytes(self) -> Result<Bytes, String> {
        let all: BytesMut = self
            .body
            .try_fold(BytesMut::new(), |mut all, chunk| async move {
                all.extend_from_slice(&chunk);
                Ok(all)
            })
            .await?;
        Ok(all.freeze())
    }

    pub async fn text(self) -> Result<String, String> {
        Ok(String::from_utf8_lossy(&self.bytes().await?).into_owned())
    }
}

/// Dropping the returned future cancels the request.
#[async_trait]
pub trait HttpClient: Send + Sync {
    /// Any HTTP answer is `Ok`, whatever its status. `Err` means there was no answer.
    async fn send(&self, req: HttpRequest) -> Result<HttpResponse, String>;
}

#[async_trait]
impl HttpClient for reqwest::Client {
    async fn send(&self, req: HttpRequest) -> Result<HttpResponse, String> {
        let method =
            reqwest::Method::from_bytes(req.method.as_bytes()).map_err(|e| e.to_string())?;
        let mut builder = self.request(method, &req.url);
        for (k, v) in &req.headers {
            builder = builder.header(k, v);
        }
        if let Some(body) = req.body {
            builder = builder.body(body);
        }
        let res = builder.send().await.map_err(|e| describe(&e))?;
        let headers = res
            .headers()
            .iter()
            .map(|(k, v)| (k.to_string(), String::from_utf8_lossy(v.as_bytes()).into_owned()))
            .collect();
        Ok(HttpResponse {
            status: res.status().as_u16(),
            headers,
            body: res.bytes_stream().map_err(|e| describe(&e)).boxed(),
        })
    }
}

/// The innermost cause ("connection refused"), which says more than reqwest's own "error sending request".
fn describe(e: &reqwest::Error) -> String {
    let mut cause: &dyn std::error::Error = e;
    while let Some(next) = cause.source() {
        cause = next;
    }
    cause.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn reads_a_body_and_its_headers() {
        let r = HttpResponse::new(200, "hello").with_header("Content-Length", "5");
        assert!(r.ok());
        assert_eq!(r.content_length(), Some(5));
        assert_eq!(r.text().await.unwrap(), "hello");
    }

    #[tokio::test]
    async fn a_refused_connection_is_an_error_with_a_reason() {
        let req = HttpRequest::new("GET", "http://127.0.0.1:1/");
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let e = client.send(req).await.err().unwrap();
        assert!(e.to_lowercase().contains("refused"), "{e}");
    }
}
