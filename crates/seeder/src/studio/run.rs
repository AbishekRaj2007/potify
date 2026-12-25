//! Start everything, and on Ctrl-C stop what was started. The Funnel stays on: it is a setting, and costs
//! nothing.

use std::{
    cell::RefCell,
    fs::{self, File, OpenOptions},
    path::Path,
    process::Stdio,
    sync::Arc,
    time::Duration,
};

use anyhow::{Context, Result, bail, ensure};
use swarmplay_core::http::HttpClient;
use tokio::{
    process::{Child, Command},
    time::{sleep, timeout},
};
use url::Url;

use super::{StudioPaths, funnel_covers, is_up, output, probe};
use crate::{
    butterdb::ButterConfig,
    config::Config,
    dashboard::{Studio, server::start_dashboard},
    gateway_sync::{GatewaySyncConfig, watch::watch},
};

struct Session<'a> {
    cfg: &'a Config,
    paths: &'a StudioPaths,
    http: Arc<dyn HttpClient>,
    /// Programs this run started, in order.
    started: RefCell<Vec<Child>>,
}

/// Run the studio until `stop` completes.
pub async fn run_studio(
    cfg: &Config,
    paths: &StudioPaths,
    http: Arc<dyn HttpClient>,
    port: u16,
    open: bool,
    stop: impl Future<Output = ()>,
) -> Result<()> {
    let session = Session { cfg, paths, http, started: RefCell::default() };
    let result = tokio::select! {
        r = session.serve(port, open) => r,
        () = stop => Ok(()),
    };
    let started = session.started.into_inner();
    if !started.is_empty() {
        println!("\nStopping what this command started…");
    }
    for child in started.into_iter().rev() {
        interrupt(child).await;
    }
    result
}

/// Ask a program to stop as Ctrl-C would, and give it time to save its work.
async fn interrupt(mut child: Child) {
    let Some(pid) = child.id() else { return };
    output("kill", &["-INT", &pid.to_string()]).await;
    if timeout(Duration::from_secs(10), child.wait()).await.is_err() {
        println!("! process {pid} is still stopping");
    }
}

fn log_file(dir: &Path, name: &str) -> Result<File> {
    fs::create_dir_all(dir)?;
    let mut options = OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options
        .open(dir.join(name))
        .with_context(|| format!("cannot write {}", dir.join(name).display()))
}

impl Session<'_> {
    async fn serve(&self, port: u16, open: bool) -> Result<()> {
        let store = ButterConfig::load(&self.cfg.butterdb_file)?;
        self.ensure_butterdb(&store.endpoint).await?;
        if let Err(e) = self.ensure_funnel(&store).await {
            println!("! Tunnel        could not check or start: {e:#}");
        }
        let studio = Studio::new(self.cfg.clone(), store, self.http.clone());
        let url = start_dashboard(studio, port).await?;
        println!("✓ Dashboard     {url}");
        if open && let Err(e) = Command::new("open").arg(&url).stdout(Stdio::null()).spawn() {
            println!("! Browser       could not open it ({e}); use the link above");
        }
        let gateway = match self.start_gateway().await {
            Ok(gateway) => gateway,
            Err(e) => {
                println!("! Gateway       {e:#}");
                None
            }
        };
        println!("\nSwarmplay studio is running. Keep this window open; Ctrl-C stops it.");
        match gateway {
            Some(g) => watch(self.cfg, &g, self.http.clone()).await,
            None => std::future::pending().await,
        }
    }

    /// Start a program and wait until it answers.
    async fn start(
        &self,
        program: &Path,
        args: &[&str],
        dir: &Path,
        log: &str,
        url: &str,
        seconds: u32,
    ) -> Result<()> {
        let out = log_file(&self.paths.log_dir, log)?;
        let child = Command::new(program)
            .args(args)
            .current_dir(dir)
            .stdin(Stdio::null())
            .stdout(out.try_clone()?)
            .stderr(out)
            .spawn()
            .with_context(|| format!("cannot start {}", program.display()))?;
        self.started.borrow_mut().push(child);
        for _ in 0..seconds {
            if is_up(&*self.http, url).await {
                return Ok(());
            }
            let ended = self.started.borrow_mut().last_mut().map(Child::try_wait);
            if matches!(ended, Some(Ok(Some(_)))) {
                break;
            }
            sleep(Duration::from_secs(1)).await;
        }
        bail!("it did not start. See the log: {}", self.paths.log_dir.join(log).display())
    }

    async fn ensure_butterdb(&self, endpoint: &str) -> Result<()> {
        let (url, bin) = (format!("{endpoint}/"), &self.paths.butterdbd);
        if is_up(&*self.http, &url).await {
            println!("✓ ButterDB      already running");
            return Ok(());
        }
        ensure!(
            bin.exists(),
            "butterdbd not found at {} (set BUTTERDBD_BIN to its path).",
            bin.display()
        );
        println!("… ButterDB      starting");
        let config = self.paths.butterdbd_config.to_string_lossy();
        let dir = bin.ancestors().nth(2).unwrap_or(Path::new("/"));
        let args = ["serve", "--config", &config];
        self.start(bin, &args, dir, "butterdbd.log", &url, 60).await.context("ButterDB")?;
        println!("✓ ButterDB      started");
        Ok(())
    }

    /// Turn a Tailscale Funnel on for a public address, unless it is on. Other addresses are left alone.
    async fn turn_on_funnel(&self, public_url: &str, target: &str) -> Result<bool> {
        let url = Url::parse(public_url)?;
        if !url.host_str().unwrap_or_default().ends_with(".ts.net") {
            return Ok(false);
        }
        let status = output(&self.paths.tailscale, &["funnel", "status"]).await.unwrap_or_default();
        if !funnel_covers(&status, public_url) {
            let port = format!("--https={}", url.port_or_known_default().unwrap_or(443));
            let on = output(&self.paths.tailscale, &["funnel", "--bg", &port, target]).await;
            on.context("tailscale refused; try `tailscale funnel status`")?;
        }
        Ok(true)
    }

    async fn ensure_funnel(&self, store: &ButterConfig) -> Result<()> {
        if self.turn_on_funnel(&store.public_url, &store.endpoint).await? {
            println!("✓ Tunnel        on (Tailscale Funnel)");
        }
        let url = &store.public_url;
        if is_up(&*self.http, &format!("{url}/")).await {
            println!("✓ Public link   {url} reachable");
        } else {
            println!(
                "! Public link   {url} not reachable yet; listeners cannot stream until it is"
            );
        }
        Ok(())
    }

    /// ButterGateway, if it is set up. Returns its settings when new songs should be added by themselves.
    async fn start_gateway(&self) -> Result<Option<GatewaySyncConfig>> {
        if !self.cfg.gateway_file.exists() {
            return Ok(None);
        }
        let g = GatewaySyncConfig::load(&self.cfg.gateway_file)?;
        let health = format!("{}/healthz", g.base_url);
        if probe(&*self.http, &health).await == Some(200) {
            println!("✓ Gateway       already running");
        } else {
            let dir = &self.paths.gateway_dir;
            let bin = dir.join("butter-gateway");
            ensure!(bin.exists(), "not found at {} (set BUTTER_GATEWAY_DIR)", bin.display());
            self.start(&bin, &["serve"], dir, "gateway.log", &health, 30).await?;
            println!("✓ Gateway       started");
        }
        if self.turn_on_funnel(&g.public_url, &g.base_url).await? {
            println!("✓ Gateway link  {}", g.public_url);
        }
        if g.auto_add.is_none() {
            println!("! Auto-add      off: set \"autoAdd\" in {}", self.cfg.gateway_file.display());
            return Ok(None);
        }
        println!("✓ Auto-add      watching your ButterDB bucket every minute for new songs");
        Ok(Some(g))
    }
}

#[cfg(all(test, unix))]
mod tests {
    use swarmplay_core::http::{HttpRequest, HttpResponse};
    use tokio::sync::oneshot;

    use super::*;
    use crate::dashboard::testing::{Project, reply};

    /// ButterDB answers once its program has written `up`, and says goodbye when it is interrupted.
    const FAKE_DB: &str = "#!/bin/sh\ntrap 'echo stopped >> log; exit 0' INT\necho $* > up\n\
                           while true; do sleep 0.05; done\n";

    struct Setup {
        p: Project,
        paths: StudioPaths,
        up: std::path::PathBuf,
    }

    impl Setup {
        fn new(program: &str) -> Self {
            use std::os::unix::fs::PermissionsExt;
            let mut p = Project::new();
            let home = p.path("home");
            fs::create_dir_all(home.join("projects/ButterDB/bin")).unwrap();
            let paths = StudioPaths::load(&|_| None, &home);
            fs::write(&paths.butterdbd, program).unwrap();
            fs::set_permissions(&paths.butterdbd, PermissionsExt::from_mode(0o755)).unwrap();
            let settings = p.path("butterdb.json");
            fs::write(
                &settings,
                r#"{"endpoint":"http://127.0.0.1:1","publicUrl":"https://h.example",
                "bucket":"b","accessKeyId":"k","secretAccessKey":"s"}"#,
            )
            .unwrap();
            fs::set_permissions(&settings, PermissionsExt::from_mode(0o600)).unwrap();
            p.studio.cfg.butterdb_file = settings;
            p.studio.cfg.gateway_file = p.path("no-gateway.json");
            let up = home.join("projects/ButterDB/up");
            Self { p, paths, up }
        }

        fn network(&self, answer: impl Fn(&HttpRequest) -> bool + Send + Sync + 'static) {
            self.p.web.answer(move |req| -> Result<HttpResponse, String> {
                if answer(req) { Ok(reply(403, None)) } else { Err("connection refused".into()) }
            });
        }

        async fn run(&self, stop: impl Future<Output = ()>) -> Result<()> {
            run_studio(&self.p.studio.cfg, &self.paths, self.p.web.clone(), 0, false, stop).await
        }
    }

    #[tokio::test]
    async fn starts_butterdb_and_stops_it_again() {
        let s = Setup::new(FAKE_DB);
        let up = s.up.clone();
        let (send, stopped) = oneshot::channel();
        let send = std::sync::Mutex::new(Some(send));
        s.network(move |req| {
            // The public link is checked after ButterDB is up: a good moment to stop.
            if req.url.starts_with("https://h.example")
                && let Some(send) = send.lock().unwrap().take()
            {
                let _ = send.send(());
            }
            up.exists()
        });
        s.run(async { drop(stopped.await) }).await.unwrap();
        assert!(fs::read_to_string(&s.up).unwrap().starts_with("serve --config"));
        assert_eq!(fs::read_to_string(s.up.with_file_name("log")).unwrap(), "stopped\n");
    }

    #[tokio::test]
    async fn a_butterdb_that_is_already_running_is_left_alone() {
        let s = Setup::new(FAKE_DB);
        s.network(|_| true);
        s.run(sleep(Duration::from_millis(100))).await.unwrap();
        assert!(!s.up.exists());
    }

    #[tokio::test]
    async fn says_where_the_log_is_when_butterdb_fails() {
        let s = Setup::new("#!/bin/sh\necho broken config\nexit 1\n");
        s.network(|_| false);
        let e = format!("{:#}", s.run(std::future::pending()).await.unwrap_err());
        assert!(e.contains("butterdbd.log"), "{e}");
        let log = fs::read_to_string(s.paths.log_dir.join("butterdbd.log")).unwrap();
        assert_eq!(log, "broken config\n");
    }
}
