//! `swarmplay studio-login install|uninstall|status`: start ButterDB when the publisher logs in to the Mac,
//! and again if it stops, with a launchd agent of that user. `uninstall` removes it completely.

use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

use anyhow::{Context, Result, ensure};
use swarmplay_core::http::HttpClient;
use tokio::time::sleep;

use super::{StudioPaths, is_up, output};
use crate::files::{Access, write_file};

const LABEL: &str = "app.swarmplay.butterdbd";

fn xml(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// The agent runs only ButterDB, the part that must stay up for listeners.
fn launch_agent(p: &StudioPaths) -> String {
    let text = |path: &Path| xml(&path.to_string_lossy());
    let (bin, config) = (text(&p.butterdbd), text(&p.butterdbd_config));
    let log = text(&p.log_dir.join("butterdbd.log"));
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>{bin}</string>
    <string>serve</string>
    <string>--config</string>
    <string>{config}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>30</integer>
  <key>StandardOutPath</key>
  <string>{log}</string>
  <key>StandardErrorPath</key>
  <string>{log}</string>
</dict>
</plist>
"#
    )
}

pub struct Login<'a> {
    pub paths: &'a StudioPaths,
    pub home: &'a Path,
    /// Where ButterDB answers on this machine.
    pub endpoint: &'a str,
    pub http: &'a dyn HttpClient,
}

impl Login<'_> {
    fn plist(&self) -> PathBuf {
        self.home.join("Library/LaunchAgents").join(format!("{LABEL}.plist"))
    }

    /// launchd's name for this user's session.
    async fn domain() -> Result<String> {
        let uid = output("id", &["-u"]).await.context("cannot find the user id")?;
        Ok(format!("gui/{}", uid.trim()))
    }

    async fn is_loaded(&self) -> Result<bool> {
        let service = format!("{}/{LABEL}", Self::domain().await?);
        Ok(output("launchctl", &["print", &service]).await.is_some())
    }

    async fn answers(&self) -> bool {
        is_up(self.http, &format!("{}/", self.endpoint)).await
    }

    pub async fn install(&self) -> Result<()> {
        let bin = self.paths.butterdbd.display();
        ensure!(self.paths.butterdbd.exists(), "butterdbd not found at {bin}.");
        if self.is_loaded().await? {
            println!("Already installed: ButterDB starts at login.");
            return Ok(());
        }
        // One started by hand holds the lock on the data, so launchd's copy would fail again and again.
        ensure!(
            !self.answers().await,
            "ButterDB is already running (started by hand). Stop it first (Ctrl-C in its terminal tab), \
             then run install again."
        );
        fs::create_dir_all(&self.paths.log_dir)?;
        write_file(&self.plist(), launch_agent(self.paths).as_bytes(), Access::Normal)?;
        let plist = self.plist();
        let args = ["bootstrap", &Self::domain().await?, &plist.to_string_lossy()];
        output("launchctl", &args)
            .await
            .with_context(|| format!("launchctl did not accept {}", plist.display()))?;
        println!("Installed. Waiting for ButterDB to answer…");
        let log = self.paths.log_dir.join("butterdbd.log");
        for _ in 0..60 {
            if self.answers().await {
                println!("✓ ButterDB is running and starts at every login. Log: {}", log.display());
                return Ok(());
            }
            sleep(Duration::from_secs(1)).await;
        }
        println!(
            "! Installed, but ButterDB has not answered yet. Check the log: {}",
            log.display()
        );
        Ok(())
    }

    pub async fn uninstall(&self) -> Result<()> {
        if self.is_loaded().await? {
            output("launchctl", &["bootout", &format!("{}/{LABEL}", Self::domain().await?)]).await;
        }
        if self.plist().exists() {
            fs::remove_file(self.plist())?;
        }
        println!(
            "Removed: ButterDB no longer starts at login (and the copy it started is stopped)."
        );
        Ok(())
    }

    pub async fn status(&self) -> Result<()> {
        let installed = if self.plist().exists() { "installed" } else { "not installed" };
        let loaded = if self.is_loaded().await? { " (loaded)" } else { "" };
        let answering = if self.answers().await { "answering" } else { "not answering" };
        println!("start at login: {installed}{loaded}");
        println!("ButterDB:       {answering} at {}", self.endpoint);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_agent_runs_butterdb_at_login_and_escapes_paths() {
        let mut paths = StudioPaths::load(&|_| None, Path::new("/Users/me"));
        paths.butterdbd_config = "/Users/me/.butterdb/a&b.toml".into();
        let plist = launch_agent(&paths);
        for part in [
            "<string>app.swarmplay.butterdbd</string>",
            "<string>/Users/me/projects/ButterDB/bin/butterdbd</string>\n    <string>serve</string>",
            "<string>/Users/me/.butterdb/a&amp;b.toml</string>",
            "<key>KeepAlive</key>\n  <true/>",
            "<key>RunAtLoad</key>\n  <true/>",
            "/Users/me/.swarmplay/logs/butterdbd.log",
        ] {
            assert!(plist.contains(part), "{part}");
        }
    }
}
