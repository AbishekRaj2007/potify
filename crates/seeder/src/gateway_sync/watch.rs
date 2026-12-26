//! `swarmplay catalog watch`: songs uploaded in the ButterDB app appear in Swarmplay by themselves. Every
//! minute it syncs the bucket. When the catalog changed, it commits only the catalog files and pushes them,
//! so the site is deployed again.
//!
//! A commit or push that fails is not lost: the state says what is owed, and the next minute tries again.

use std::{collections::HashSet, path::Path, sync::Arc, time::Duration};

use anyhow::{Result, bail, ensure};
use swarmplay_core::http::HttpClient;
use tokio::process::Command;

use super::{
    GatewaySyncConfig,
    sync::{SyncOptions, run_sync},
};
use crate::config::Config;

const EVERY: Duration = Duration::from_secs(60);
const CATALOG_PATHS: [&str; 2] = ["apps/web/public/catalog", "catalog/seed.json"];
/// The branch that the site is deployed from.
const DEPLOYED: &str = "main";

/// What is still owed to GitHub.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct PublishState {
    /// Songs in the catalog that are not committed yet.
    pub titles: Vec<String>,
    /// There is a catalog commit that is not pushed yet.
    pub unpushed: bool,
}

async fn git(repo: &Path, args: &[&str]) -> Result<String> {
    let out = Command::new("git").arg("-C").arg(repo).args(args).output().await?;
    if !out.status.success() {
        bail!("git {}: {}", args[0], String::from_utf8_lossy(&out.stderr).trim());
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_owned())
}

/// Commit catalog changes, never other files, and push them. Returns a note for the log, or `None` when
/// there was nothing to do.
pub async fn publish_catalog(repo: &Path, state: &mut PublishState) -> Result<Option<String>> {
    let on_catalog = |args: &[&'static str]| [args, &["--"], &CATALOG_PATHS].concat();
    // This lists changed and untracked files, such as a new .torrent.
    if !git(repo, &on_catalog(&["status", "--porcelain"])).await?.is_empty() {
        git(repo, &on_catalog(&["add"])).await?;
        let songs = if state.titles.is_empty() { "songs".into() } else { state.titles.join(", ") };
        let message = format!("Add {songs} to the catalog (auto-sync from ButterDB)");
        let message: String = message.chars().take(200).collect();
        // With paths, `commit` leaves alone anything else that is staged.
        let args = [&["commit", "-m", &message, "--"], &CATALOG_PATHS[..]].concat();
        git(repo, &args).await?;
        *state = PublishState { titles: Vec::new(), unpushed: true };
    }
    if !state.unpushed {
        return Ok(None);
    }
    let branch = git(repo, &["rev-parse", "--abbrev-ref", "HEAD"]).await?;
    if branch != DEPLOYED {
        state.unpushed = false;
        return Ok(Some(format!(
            "committed on \"{branch}\" (not pushed: the site deploys {DEPLOYED})"
        )));
    }
    git(repo, &["push", "origin", DEPLOYED]).await?;
    state.unpushed = false;
    Ok(Some("committed and pushed; the site is redeploying".into()))
}

/// Sync and publish every minute, until the future is dropped.
pub async fn watch(
    cfg: &Config,
    gateway: &GatewaySyncConfig,
    http: Arc<dyn HttpClient>,
) -> Result<()> {
    ensure!(
        gateway.auto_add.is_some(),
        "Set \"autoAdd\" in {} first (see docs/gateway-storage.md).",
        cfg.gateway_file.display()
    );
    let opts =
        SyncOptions { auto_add: gateway.auto_add.clone(), quiet: true, ..Default::default() };
    let mut state = PublishState::default();
    let mut reported = HashSet::new();
    loop {
        match run_sync(cfg, gateway, http.clone(), &opts).await {
            Ok(r) => {
                for problem in r.skipped {
                    if reported.insert(problem.clone()) {
                        println!("! not added: {problem}");
                    }
                }
                if r.changed {
                    println!("♪ Catalog updated: {}", r.added.join(", "));
                    state.titles.extend(r.added);
                }
            }
            Err(e) => println!("! Bucket sync failed (will retry): {e:#}"),
        }
        match publish_catalog(&cfg.repo_root, &mut state).await {
            Ok(note) => note.into_iter().for_each(|n| println!("♪ {n}")),
            Err(e) => println!("! Publish failed (will retry): {e:#}"),
        }
        tokio::time::sleep(EVERY).await;
    }
}

#[cfg(test)]
mod tests {
    use std::{fs, path::PathBuf};

    use super::*;

    const SEED: &str = "catalog/seed.json";

    /// A real repository with a bare "origin" next to it.
    struct Repos {
        dir: tempfile::TempDir,
        repo: PathBuf,
    }

    impl Repos {
        async fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            let repo = dir.path().join("repo");
            for d in ["origin.git", "repo/catalog", "repo/apps/web/public/catalog"] {
                fs::create_dir_all(dir.path().join(d)).unwrap();
            }
            let r = Self { dir, repo };
            git(&r.origin(), &["init", "-q", "--bare", "-b", "main"]).await.unwrap();
            r.git(&["init", "-q", "-b", "main"]).await;
            r.git(&["config", "user.name", "Test"]).await;
            r.git(&["config", "user.email", "test@example.com"]).await;
            r.git(&["config", "commit.gpgsign", "false"]).await;
            r.git(&["remote", "add", "origin", "../origin.git"]).await;
            r.write(SEED, "0");
            r.write("apps/web/public/catalog/default.json", "{}");
            r.git(&["add", "."]).await;
            r.git(&["commit", "-q", "-m", "init"]).await;
            r.git(&["push", "-q", "-u", "origin", "main"]).await;
            r
        }

        fn origin(&self) -> PathBuf {
            self.dir.path().join("origin.git")
        }

        fn write(&self, file: &str, text: &str) {
            fs::write(self.repo.join(file), text).unwrap();
        }

        async fn git(&self, args: &[&str]) -> String {
            git(&self.repo, args).await.unwrap()
        }

        async fn subject(&self) -> String {
            self.git(&["log", "-1", "--format=%s"]).await
        }

        async fn is_pushed(&self) -> bool {
            git(&self.origin(), &["rev-parse", "main"]).await.unwrap()
                == self.git(&["rev-parse", "HEAD"]).await
        }
    }

    fn owed(title: &str) -> PublishState {
        PublishState { titles: vec![title.into()], unpushed: false }
    }

    #[tokio::test]
    async fn commits_and_pushes_only_the_catalog() {
        let r = Repos::new().await;
        let mut state = PublishState::default();
        assert_eq!(publish_catalog(&r.repo, &mut state).await.unwrap(), None);
        r.write(SEED, "1");
        r.write("apps/web/public/catalog/new.torrent", "t");
        r.write("unrelated.txt", "work in progress");
        r.write("staged.txt", "staged");
        r.git(&["add", "staged.txt"]).await;
        state = owed("Song A");
        assert!(publish_catalog(&r.repo, &mut state).await.unwrap().unwrap().contains("pushed"));
        assert_eq!(r.subject().await, "Add Song A to the catalog (auto-sync from ButterDB)");
        assert!(r.is_pushed().await && state == PublishState::default());
        let files = r.git(&["show", "--name-only", "--format=", "HEAD"]).await;
        assert_eq!(files, "apps/web/public/catalog/new.torrent\ncatalog/seed.json");
        let status = r.git(&["status", "--porcelain"]).await;
        assert!(status.contains("?? unrelated.txt") && status.contains("A  staged.txt"));
    }

    #[tokio::test]
    async fn a_failed_push_is_tried_again() {
        let r = Repos::new().await;
        r.write(SEED, "1");
        let mut state = owed("Song C");
        r.git(&["remote", "set-url", "origin", "../missing.git"]).await;
        assert!(publish_catalog(&r.repo, &mut state).await.is_err());
        assert_eq!(state, PublishState { titles: vec![], unpushed: true });
        r.git(&["remote", "set-url", "origin", "../origin.git"]).await;
        assert!(publish_catalog(&r.repo, &mut state).await.unwrap().is_some());
        assert!(r.is_pushed().await && !state.unpushed);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_failed_commit_keeps_the_titles() {
        let r = Repos::new().await;
        r.write(SEED, "1");
        let hook = r.repo.join(".git/hooks/pre-commit");
        fs::create_dir_all(hook.parent().unwrap()).unwrap();
        fs::write(&hook, "#!/bin/sh\nexit 1\n").unwrap();
        fs::set_permissions(&hook, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        let mut state = owed("Song D");
        assert!(publish_catalog(&r.repo, &mut state).await.is_err());
        assert_eq!(state, owed("Song D"));
        fs::remove_file(hook).unwrap();
        publish_catalog(&r.repo, &mut state).await.unwrap();
        assert!(r.subject().await.contains("Song D"));
    }

    #[tokio::test]
    async fn another_branch_is_committed_but_not_pushed() {
        let r = Repos::new().await;
        r.git(&["checkout", "-q", "-b", "phase-x"]).await;
        r.write(SEED, "1");
        let note = publish_catalog(&r.repo, &mut owed("E")).await.unwrap().unwrap();
        assert!(note.contains("not pushed"));
        assert!(git(&r.origin(), &["rev-parse", "--verify", "phase-x"]).await.is_err());
    }
}
