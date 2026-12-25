//! The local publisher dashboard (`docs/publisher-dashboard.md`). It runs on the publisher's machine only,
//! and the keys it reads never reach the page.

use std::{fmt, sync::Arc};

use anyhow::{Result, bail, ensure};
use swarmplay_core::{hash::is_sha256_hex, http::HttpClient, s3::S3Client};

use crate::{
    butterdb::ButterConfig,
    config::Config,
    seed_file::{SeedFile, SeedTrack},
};

pub mod actions;
pub mod guard;
pub mod health;
pub mod mirrors;
pub mod server;
pub mod site_mirror;
pub mod songs;
pub mod source;
pub mod source_check;
#[cfg(test)]
pub(crate) mod testing;

/// A request that cannot be done, with a message for the publisher.
#[derive(Debug)]
pub struct Refused(pub String);

impl fmt::Display for Refused {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Refused {}

/// `refuse!("message {x}")`: return [`Refused`] from a function.
macro_rules! refuse {
    ($($arg:tt)*) => {
        return Err($crate::dashboard::Refused(format!($($arg)*)).into())
    };
}
pub(crate) use refuse;

/// What every action needs: the project, the song store and a network.
pub struct Studio {
    pub cfg: Config,
    pub store: ButterConfig,
    pub s3: S3Client,
    pub http: Arc<dyn HttpClient>,
}

impl Studio {
    pub fn new(cfg: Config, store: ButterConfig, http: Arc<dyn HttpClient>) -> Self {
        Self { s3: store.client(http.clone()), cfg, store, http }
    }
}

/// The entry of a song in `seed.json`, by its hash.
fn find_song<'a>(seed: &'a mut SeedFile, sha256: &str) -> Result<&'a mut SeedTrack> {
    ensure!(is_sha256_hex(sha256), Refused("Not a SHA-256 hash.".into()));
    match seed.tracks.iter_mut().find(|t| t.sha256.as_deref() == Some(sha256)) {
        Some(t) => Ok(t),
        None => bail!(Refused("That song is not in seed.json.".into())),
    }
}
