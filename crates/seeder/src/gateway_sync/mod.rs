//! Serve the songs of a ButterDB project (the "personal" project in the ButterDB app) through ButterGateway's
//! public address. See `docs/gateway-storage.md`.

use std::path::Path;

use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use swarmplay_core::licenses::{ALLOWED_LICENSES, is_allowed_license, is_http_url};

use crate::files::{check_private, read_json};

mod download;
mod duration;
pub mod sync;
pub mod watch;

/// The license and source for a song without a catalog entry. Rule 1: a known license, and a source page or
/// the statement that it is the publisher's own work.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Terms {
    pub license: String,
    pub license_url: Option<String>,
    pub source: Option<String>,
    pub own_work: bool,
}

/// `~/.swarmplay/gateway.json`. No `Debug`: it holds a secret key.
#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GatewaySyncConfig {
    /// Where this machine reaches the gateway, such as `http://127.0.0.1:8787`.
    pub base_url: String,
    /// The gateway's public https address, which listeners use.
    pub public_url: String,
    pub bucket: String,
    pub access_key_id: String,
    pub secret_access_key: String,
    /// For new songs in the bucket. Without it they are listed, but never added.
    pub auto_add: Option<Terms>,
}

impl GatewaySyncConfig {
    pub fn load(file: &Path) -> Result<Self> {
        let shown = file.display();
        ensure!(file.exists(), "No {shown}. See docs/gateway-storage.md.");
        check_private(file)?;
        read_json::<Self>(file)?.checked().with_context(|| shown.to_string())
    }

    pub fn checked(mut self) -> Result<Self> {
        for (name, value) in [
            ("baseUrl", &mut self.base_url),
            ("publicUrl", &mut self.public_url),
            ("bucket", &mut self.bucket),
            ("accessKeyId", &mut self.access_key_id),
            ("secretAccessKey", &mut self.secret_access_key),
        ] {
            *value = value.trim().trim_end_matches('/').to_owned();
            ensure!(!value.is_empty(), "\"{name}\" is missing");
        }
        // Phones refuse song links that are not https, and browsers block mixed content.
        ensure!(self.public_url.starts_with("https://"), "\"publicUrl\" must be https://");
        if let Some(terms) = &self.auto_add {
            ensure!(
                is_allowed_license(&terms.license),
                "autoAdd.license must be one of {}",
                ALLOWED_LICENSES.join(", ")
            );
            ensure!(
                terms.own_work || terms.source.as_deref().is_some_and(is_http_url),
                "autoAdd needs \"ownWork\": true or a \"source\" link"
            );
        }
        Ok(self)
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn check(change: Value) -> Result<GatewaySyncConfig> {
        let mut c = json!({
            "baseUrl": "http://127.0.0.1:8787/", "publicUrl": "https://h.ts.net:8443", "bucket": "b",
            "accessKeyId": "k", "secretAccessKey": "s",
        });
        c.as_object_mut().unwrap().extend(change.as_object().unwrap().clone());
        serde_json::from_value::<GatewaySyncConfig>(c).unwrap().checked()
    }

    #[test]
    fn settings_need_every_field_and_https() {
        assert_eq!(check(json!({})).unwrap().base_url, "http://127.0.0.1:8787");
        assert!(check(json!({ "bucket": "" })).err().unwrap().to_string().contains("bucket"));
        assert!(
            check(json!({ "publicUrl": "http://h" })).err().unwrap().to_string().contains("https")
        );
    }

    #[test]
    fn songs_are_added_automatically_only_with_a_license_and_a_source() {
        let auto = |terms: Value| check(json!({ "autoAdd": terms }));
        assert!(auto(json!(null)).unwrap().auto_add.is_none());
        assert!(
            auto(json!({ "license": "CC0", "ownWork": true })).unwrap().auto_add.unwrap().own_work
        );
        assert!(auto(json!({ "license": "CC-BY-4.0", "source": "https://me.example" })).is_ok());
        assert!(auto(json!({ "license": "CC0" })).is_err());
        assert!(auto(json!({ "license": "mine", "ownWork": true })).is_err());
    }
}
