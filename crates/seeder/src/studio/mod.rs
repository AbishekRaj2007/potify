//! `swarmplay studio`: starts what a publisher needs (ButterDB, the Tailscale Funnel, the dashboard) and
//! never touches anything it did not start.

use std::{
    path::{Path, PathBuf},
    time::Duration,
};

use swarmplay_core::http::{HttpClient, HttpRequest};
use tokio::{process::Command, time::timeout};
use url::Url;

use crate::{config::Env, dashboard::health::reached};

pub mod login;
pub mod run;

/// Where the tools are on the publisher's Mac. An environment variable overrides each.
#[derive(Debug, Clone)]
pub struct StudioPaths {
    pub butterdbd: PathBuf,
    /// ButterDB's own settings, not our `butterdb.json`. The TypeScript version reads both paths from
    /// `BUTTERDB_CONFIG`, so setting it breaks one of them.
    pub butterdbd_config: PathBuf,
    pub gateway_dir: PathBuf,
    pub tailscale: PathBuf,
    pub log_dir: PathBuf,
}

impl StudioPaths {
    pub fn load(env: Env, home: &Path) -> Self {
        let path = |name: &str, default: PathBuf| env(name).map_or(default, PathBuf::from);
        Self {
            butterdbd: path("BUTTERDBD_BIN", home.join("projects/ButterDB/bin/butterdbd")),
            butterdbd_config: path("BUTTERDBD_CONFIG", home.join(".butterdb/butterdb.toml")),
            gateway_dir: path("BUTTER_GATEWAY_DIR", home.join("projects/ButterGateway")),
            tailscale: path(
                "TAILSCALE_BIN",
                "/Applications/Tailscale.app/Contents/MacOS/Tailscale".into(),
            ),
            log_dir: home.join(".swarmplay/logs"),
        }
    }
}

/// The status of an address, or `None` without an answer.
async fn probe(http: &dyn HttpClient, url: &str) -> Option<u16> {
    let answer = timeout(Duration::from_secs(8), http.send(HttpRequest::new("GET", url))).await;
    answer.ok()?.ok().map(|r| r.status)
}

/// Any answer means that the server is up, except the errors a tunnel gives when nothing is behind it.
async fn is_up(http: &dyn HttpClient, url: &str) -> bool {
    probe(http, url).await.is_some_and(reached)
}

/// The output of a command, if it could run and succeeded.
async fn output(program: impl AsRef<std::ffi::OsStr>, args: &[&str]) -> Option<String> {
    let out = Command::new(program).args(args).output().await.ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

/// Whether `tailscale funnel status` shows that this address is public. The port counts too: ButterDB and
/// the gateway are on different ports of the same name.
fn funnel_covers(status: &str, public_url: &str) -> bool {
    let Ok(wanted) = Url::parse(public_url) else { return false };
    status
        .lines()
        .filter_map(|line| line.split_once(" (Funnel on)"))
        .any(|(address, _)| Url::parse(address.trim()).is_ok_and(|u| u.origin() == wanted.origin()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_have_defaults_and_can_be_overridden() {
        let home = Path::new("/Users/me");
        let p = StudioPaths::load(&|_| None, home);
        assert_eq!(p.butterdbd, Path::new("/Users/me/projects/ButterDB/bin/butterdbd"));
        assert_eq!(p.butterdbd_config, Path::new("/Users/me/.butterdb/butterdb.toml"));
        assert_eq!(p.log_dir, Path::new("/Users/me/.swarmplay/logs"));
        let env = |name: &str| (name == "BUTTERDBD_BIN").then(|| "/opt/b".to_owned());
        assert_eq!(StudioPaths::load(&env, home).butterdbd, Path::new("/opt/b"));
    }

    #[test]
    fn recognises_a_funnel_that_covers_our_address() {
        let status = "\n# Funnel on:\n#     - https://mac.tail1.ts.net\n\n\
                      https://mac.tail1.ts.net (Funnel on)\n|-- / proxy http://127.0.0.1:9000\n\n\
                      https://mac.tail1.ts.net:8443 (tailnet only)\n";
        assert!(funnel_covers(status, "https://mac.tail1.ts.net"));
        assert!(!funnel_covers(status, "https://mac.tail1.ts.net:8443"));
        assert!(!funnel_covers(status, "https://other.tail1.ts.net"));
        assert!(!funnel_covers("No serve config", "https://mac.tail1.ts.net"));
    }
}
