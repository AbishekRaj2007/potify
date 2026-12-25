//! AWS Signature Version 4 (header auth). The clock is passed in, so the tests can use Amazon's published
//! examples.

use std::collections::BTreeMap;

use hmac::{Hmac, KeyInit, Mac};
use percent_encoding::percent_decode_str;
use sha2::Sha256;
use url::{Position, Url};

use crate::{
    hash::{sha256_hex, to_hex},
    js,
};

pub(crate) fn hmac_sha256(key: &[u8], message: &str) -> Vec<u8> {
    // HMAC takes a key of any length.
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC accepts every key length");
    mac.update(message.as_bytes());
    mac.finalize().into_bytes().to_vec()
}

/// RFC 3986 encoding: `encodeURIComponent`, and also `! ' ( ) *`.
pub(crate) fn rfc3986(s: &str) -> String {
    let special = |c: char| "!'()*".contains(c);
    let encoded = js::encode_uri_component(s);
    encoded
        .chars()
        .map(|c| if special(c) { format!("%{:02X}", c as u32) } else { c.into() })
        .collect()
}

/// S3 does not encode twice: each path segment is encoded once.
fn canonical_path(path: &str) -> String {
    let segment = |s: &str| rfc3986(&percent_decode_str(s).decode_utf8_lossy());
    path.split('/').map(segment).collect::<Vec<_>>().join("/")
}

fn canonical_query(url: &Url) -> String {
    let mut pairs: Vec<_> = url.query_pairs().map(|(k, v)| (rfc3986(&k), rfc3986(&v))).collect();
    pairs.sort();
    pairs.iter().map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>().join("&")
}

#[derive(Clone)]
pub struct Credentials {
    pub access_key_id: String,
    pub secret_access_key: String,
    pub region: String,
}

/// Every header the request must carry, `authorization` included. `payload_hash` is the hex SHA-256 of the
/// body, and `now` is in milliseconds since the epoch.
pub fn sign_request(
    method: &str,
    url: &Url,
    headers: &[(&str, &str)],
    payload_hash: &str,
    creds: &Credentials,
    now: i64,
) -> BTreeMap<String, String> {
    // 2013-05-24T00:00:00.000Z becomes 20130524T000000Z.
    let iso = js::iso_string(now);
    let date: String = iso[..19].chars().filter(|c| !"-:".contains(*c)).chain(['Z']).collect();
    let day = &date[..8];

    let mut all: BTreeMap<String, String> =
        headers.iter().map(|(k, v)| (k.to_lowercase(), v.trim().to_owned())).collect();
    all.insert("host".into(), url[Position::BeforeHost..Position::AfterPort].to_owned());
    all.insert("x-amz-date".into(), date.clone());
    all.insert("x-amz-content-sha256".into(), payload_hash.to_owned());

    let signed_headers = all.keys().cloned().collect::<Vec<_>>().join(";");
    let canonical_headers: String = all.iter().map(|(k, v)| format!("{k}:{v}\n")).collect();
    let canonical = [
        method.to_uppercase(),
        canonical_path(url.path()),
        canonical_query(url),
        canonical_headers,
        signed_headers.clone(),
        payload_hash.to_owned(),
    ]
    .join("\n");

    let scope = format!("{day}/{}/s3/aws4_request", creds.region);
    let to_sign = format!("AWS4-HMAC-SHA256\n{date}\n{scope}\n{}", sha256_hex(canonical));
    let secret = format!("AWS4{}", creds.secret_access_key);
    let key = [day, &creds.region, "s3", "aws4_request"]
        .iter()
        .fold(secret.into_bytes(), |key, part| hmac_sha256(&key, part));
    let signature = to_hex(&hmac_sha256(&key, &to_sign));
    let id = &creds.access_key_id;
    all.insert(
        "authorization".into(),
        format!(
            "AWS4-HMAC-SHA256 Credential={id}/{scope}, SignedHeaders={signed_headers}, \
             Signature={signature}"
        ),
    );
    all
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Amazon's published examples ("Authenticating Requests: Using the Authorization Header").
    fn authorization(method: &str, url: &str, headers: &[(&str, &str)], body: &str) -> String {
        let creds = Credentials {
            access_key_id: "AKIAIOSFODNN7EXAMPLE".into(),
            secret_access_key: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY".into(),
            region: "us-east-1".into(),
        };
        let now = 1_369_353_600_000; // 2013-05-24T00:00:00Z
        let url = Url::parse(url).unwrap();
        sign_request(method, &url, headers, &sha256_hex(body), &creds, now)["authorization"].clone()
    }

    #[test]
    fn matches_the_get_object_example() {
        let url = "https://examplebucket.s3.amazonaws.com/test.txt";
        let auth = authorization("GET", url, &[("Range", "bytes=0-9")], "");
        assert!(auth.ends_with(
            "SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, \
             Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41"
        ));
    }

    #[test]
    fn matches_the_put_object_example_with_a_dollar_in_the_key() {
        let headers = [
            ("Date", "Fri, 24 May 2013 00:00:00 GMT"),
            ("x-amz-storage-class", "REDUCED_REDUNDANCY"),
        ];
        let url = "https://examplebucket.s3.amazonaws.com/test$file.text";
        let auth = authorization("PUT", url, &headers, "Welcome to Amazon S3.");
        let want = "98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd";
        assert!(auth.ends_with(want), "{auth}");
    }

    #[test]
    fn matches_the_list_objects_example() {
        let url = "https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J";
        let want = "34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7";
        assert!(authorization("GET", url, &[], "").ends_with(want));
    }

    #[test]
    fn encodes_what_encode_uri_component_leaves_alone() {
        assert_eq!(rfc3986("a (b)!*'.flac"), "a%20%28b%29%21%2A%27.flac");
    }
}
