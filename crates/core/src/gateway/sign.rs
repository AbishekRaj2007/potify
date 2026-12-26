//! Request signing (`BUTTER1-HMAC-SHA256`, ButterGateway README section 8.2).
//!
//! The signature is an HMAC-SHA256 over 8 lines: the scheme, method, escaped path, sorted query, date, body
//! hash, content type and idempotency key.

use url::form_urlencoded;

use crate::{
    hash::{sha256_hex, to_hex},
    s3::sigv4::{hmac_sha256, rfc3986},
};

/// `/v1/buckets/{bucket}/objects/{key}`. The gateway rebuilds the path the way Go does, which also escapes
/// `( ) ! * '`, so a key such as "Song (From X).flac" must be sent and signed with those escaped too.
pub fn object_path(bucket: &str, key: &str) -> String {
    let key: Vec<String> = key.split('/').map(rfc3986).collect();
    format!("/v1/buckets/{}/objects/{}", rfc3986(bucket), key.join("/"))
}

/// Query string with sorted keys and form-encoded values, as the signed text wants it.
pub(super) fn canonical_query(params: &[(&str, &str)]) -> String {
    let mut sorted = params.to_vec();
    sorted.sort_unstable();
    form_urlencoded::Serializer::new(String::new()).extend_pairs(sorted).finish()
}

#[derive(Debug, Clone, Default)]
pub struct ButterRequest<'a> {
    pub method: &'a str,
    /// Already escaped, for example from [`object_path`].
    pub path: &'a str,
    /// Already sorted and encoded. It may be empty.
    pub query: &'a str,
    pub body: &'a [u8],
    pub content_type: Option<&'a str>,
    pub idempotency_key: Option<&'a str>,
}

/// The headers a signed request must carry. `now` is in milliseconds since the epoch.
pub fn sign_butter_request(
    r: &ButterRequest,
    key_id: &str,
    secret: &str,
    now: i64,
) -> Vec<(String, String)> {
    let date = (now / 1000).to_string();
    let sha = sha256_hex(r.body);
    let canonical = [
        "BUTTER1-HMAC-SHA256",
        &r.method.to_uppercase(),
        r.path,
        r.query,
        &date,
        &sha,
        &r.content_type.unwrap_or_default().to_lowercase(),
        r.idempotency_key.unwrap_or_default(),
    ]
    .join("\n");
    let signature = to_hex(&hmac_sha256(secret.as_bytes(), &canonical));
    let authorization = format!("BUTTER1-HMAC-SHA256 Credential={key_id}, Signature={signature}");
    let mut headers = vec![
        ("x-butter-date".to_owned(), date),
        ("x-butter-content-sha256".to_owned(), sha),
        ("authorization".to_owned(), authorization),
    ];
    headers.extend(r.content_type.map(|t| ("content-type".to_owned(), t.to_owned())));
    headers.extend(r.idempotency_key.map(|k| ("idempotency-key".to_owned(), k.to_owned())));
    headers
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_795_104_000_000; // 2026-11-19T16:00:00Z
    const EMPTY_SHA256: &str = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

    /// Sign, and compare with an HMAC over the 8 lines written out by hand.
    fn check(r: ButterRequest, lines: [&str; 8]) {
        let headers = sign_butter_request(&r, "KEY", "shhh", NOW);
        let expected = to_hex(&hmac_sha256(b"shhh", &lines.join("\n")));
        let auth = &headers.iter().find(|(k, _)| k == "authorization").unwrap().1;
        assert_eq!(*auth, format!("BUTTER1-HMAC-SHA256 Credential=KEY, Signature={expected}"));
    }

    #[test]
    fn signs_the_8_lines_the_readme_describes() {
        let (path, query) = ("/v1/buckets/movies/objects", canonical_query(&[("maxKeys", "1")]));
        check(
            ButterRequest { method: "get", path, query: &query, ..Default::default() },
            ["BUTTER1-HMAC-SHA256", "GET", path, "maxKeys=1", "1795104000", EMPTY_SHA256, "", ""],
        );
        let body = br#"{"a":1}"#;
        let r = ButterRequest {
            method: "POST",
            path: "/v1/x",
            body,
            content_type: Some("Application/JSON"),
            idempotency_key: Some("once"),
            ..Default::default()
        };
        let sha = sha256_hex(body);
        let kind = "application/json";
        check(r, ["BUTTER1-HMAC-SHA256", "POST", "/v1/x", "", "1795104000", &sha, kind, "once"]);
    }

    #[test]
    fn escapes_paths_like_go_and_sorts_the_query() {
        assert_eq!(
            object_path("songs", "a b/c (1)!.flac"),
            "/v1/buckets/songs/objects/a%20b/c%20%281%29%21.flac"
        );
        assert_eq!(canonical_query(&[("b", "x y"), ("a", "1&2")]), "a=1%262&b=x+y");
    }
}
