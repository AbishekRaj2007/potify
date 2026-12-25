//! `swarmplay`: one command line for everything a publisher runs. `docs/rust-port.md` lists the matching
//! `pnpm` scripts.

use std::{path::PathBuf, process::ExitCode};

use anyhow::{Context, Result, bail};
use clap::{Args, Parser, Subcommand, ValueEnum};
use swarmplay_seeder::{
    build_catalog::build_catalog,
    butterdb::{self, ButterConfig, http_client},
    catalog_sign::{keygen, sign_catalog},
    config::{Config, find_repo_root, real_env},
    dashboard::{Studio, server::start_dashboard},
    files::read_json,
    gateway_sync::{
        GatewaySyncConfig, Terms,
        sync::{AddRequest, SyncOptions, run_sync},
        watch::watch,
    },
    live::seeder::run_seeder,
    relay::start_relay,
    studio::{StudioPaths, login::Login, run::run_studio},
    tracker::start_tracker,
    validate::validate_seed,
};

/// Publisher tools for Swarmplay.
#[derive(Parser)]
#[command(name = "swarmplay")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Build, check and sign the catalog
    #[command(subcommand)]
    Catalog(Catalog),
    /// Seed the library to listeners' browsers (always on)
    Seed,
    /// Open the publisher dashboard, on this machine only
    Dashboard {
        #[arg(long, env = "DASHBOARD_PORT", default_value_t = 3200)]
        port: u16,
    },
    /// Start ButterDB, its public link and the dashboard together
    Studio {
        #[arg(long, env = "DASHBOARD_PORT", default_value_t = 3200)]
        port: u16,
        /// Do not open the browser
        #[arg(long)]
        no_open: bool,
    },
    /// Start ButterDB at every login (macOS)
    StudioLogin {
        #[arg(value_enum, default_value = "status")]
        action: LoginAction,
    },
    /// Run a local tracker (development only)
    Tracker {
        #[arg(long, env = "TRACKER_PORT", default_value_t = 8000)]
        port: u16,
    },
    /// Run a local Nostr relay (tests only)
    Relay {
        #[arg(long, env = "RELAY_PORT", default_value_t = 8001)]
        port: u16,
    },
}

#[derive(Subcommand)]
enum Catalog {
    /// Create the channel's signing key (once)
    Keygen,
    /// Hash the audio files and build the .torrent files
    Build,
    /// Sign the catalog again, for example after editing blocked.json
    Sign,
    /// Build, then sign
    Publish,
    /// Upload the songs to the ButterDB bucket, then sign
    PushButterdb,
    /// List what is in the ButterDB bucket
    LsButterdb,
    /// Serve the songs of the ButterDB app through ButterGateway
    SyncGateway(SyncGateway),
    /// Sync every minute, commit the catalog and push it
    Watch,
    /// Check that every song has a license and a source
    Validate {
        /// Another file to check, instead of catalog/seed.json
        file: Option<PathBuf>,
    },
}

#[derive(Clone, ValueEnum)]
enum LoginAction {
    Install,
    Uninstall,
    Status,
}

#[derive(Args)]
struct SyncGateway {
    /// Report only, change nothing
    #[arg(long)]
    dry_run: bool,
    /// Add this file of the bucket to the catalog; it needs a license, and a source or --own-work
    #[arg(long, value_name = "FILE", requires = "license")]
    add: Option<String>,
    #[arg(long)]
    license: Option<String>,
    #[arg(long)]
    license_url: Option<String>,
    /// The page the song comes from
    #[arg(long)]
    source: Option<String>,
    /// It is your own work and you hold the rights
    #[arg(long)]
    own_work: bool,
    #[arg(long)]
    title: Option<String>,
    #[arg(long)]
    artist: Option<String>,
}

impl SyncGateway {
    fn options(self) -> SyncOptions {
        let terms = Terms {
            license: self.license.unwrap_or_default(),
            license_url: self.license_url,
            source: self.source,
            own_work: self.own_work,
        };
        let (title, artist) = (self.title, self.artist);
        let add = self.add.map(|key| AddRequest { key, terms, title, artist });
        SyncOptions { dry_run: self.dry_run, add, ..SyncOptions::default() }
    }
}

/// Completes on Ctrl-C, or when a service manager asks the program to stop.
async fn stop_signal() {
    let ctrl_c = async { drop(tokio::signal::ctrl_c().await) };
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        if let Ok(mut term) = signal(SignalKind::terminate()) {
            tokio::select! {
                () = ctrl_c => {}
                _ = term.recv() => {}
            }
            return;
        }
    }
    ctrl_c.await;
}

fn config() -> Result<Config> {
    let here = std::env::current_dir()?;
    let root = find_repo_root(&here, &real_env).context(
        "run this inside the repository (no catalog/seed.json found), or set SWARMPLAY_ROOT",
    )?;
    Ok(Config::load(&root, &real_env))
}

fn home() -> Result<PathBuf> {
    std::env::home_dir().context("no home folder")
}

async fn catalog(command: Catalog) -> Result<()> {
    match command {
        Catalog::Keygen => drop(keygen(&config()?)?),
        Catalog::Build => build_catalog(&config()?).await?,
        Catalog::Sign => drop(sign_catalog(&config()?)?),
        Catalog::Publish => {
            let cfg = config()?;
            build_catalog(&cfg).await?;
            sign_catalog(&cfg)?;
        }
        Catalog::PushButterdb => butterdb::push_all(&config()?, http_client()).await?,
        Catalog::LsButterdb => butterdb::list(&config()?, http_client()).await?,
        Catalog::SyncGateway(args) => {
            let cfg = config()?;
            let gateway = GatewaySyncConfig::load(&cfg.gateway_file)?;
            run_sync(&cfg, &gateway, http_client(), &args.options()).await?;
        }
        Catalog::Watch => {
            let cfg = config()?;
            let gateway = GatewaySyncConfig::load(&cfg.gateway_file)?;
            println!("Watching your ButterDB bucket for new songs (every minute). Ctrl-C stops.");
            tokio::select! {
                r = watch(&cfg, &gateway, http_client()) => r?,
                () = stop_signal() => {}
            }
        }
        Catalog::Validate { file } => {
            let file = file.map_or_else(|| config().map(|c| c.seed_json), Ok)?;
            match validate_seed(&read_json(&file)?) {
                Ok(n) => println!("{} OK: {n} tracks, all with license + source", file.display()),
                Err(problems) => bail!(problems.join("\n")),
            }
        }
    }
    Ok(())
}

async fn run(cli: Cli) -> Result<()> {
    match cli.command {
        Command::Catalog(command) => catalog(command).await?,
        Command::Seed => {
            let cfg = config()?;
            tokio::select! {
                r = run_seeder(&cfg) => r?,
                () = stop_signal() => {}
            }
        }
        Command::Dashboard { port } => {
            let cfg = config()?;
            let store = ButterConfig::load(&cfg.butterdb_file)?;
            let url = start_dashboard(Studio::new(cfg, store, http_client()), port).await?;
            println!("Swarmplay dashboard (this machine only): {url}");
            println!("Open that link once; Ctrl-C stops the dashboard.");
            stop_signal().await;
        }
        Command::Studio { port, no_open } => {
            let paths = StudioPaths::load(&real_env, &home()?);
            run_studio(&config()?, &paths, http_client(), port, !no_open, stop_signal()).await?;
        }
        Command::StudioLogin { action } => {
            let home = home()?;
            let paths = StudioPaths::load(&real_env, &home);
            let store = ButterConfig::load(&config()?.butterdb_file)?;
            let http = http_client();
            let endpoint = &store.endpoint;
            let login = Login { paths: &paths, home: &home, endpoint, http: &*http };
            match action {
                LoginAction::Install => login.install().await?,
                LoginAction::Uninstall => login.uninstall().await?,
                LoginAction::Status => login.status().await?,
            }
        }
        Command::Tracker { port } => {
            let at = start_tracker(&format!("0.0.0.0:{port}")).await?;
            println!("tracker listening on ws://localhost:{} (development only)", at.port());
            stop_signal().await;
        }
        Command::Relay { port } => {
            let at = start_relay(&format!("127.0.0.1:{port}")).await?;
            println!("nostr relay (dev only) on ws://localhost:{}", at.port());
            stop_signal().await;
        }
    }
    Ok(())
}

#[tokio::main]
async fn main() -> ExitCode {
    match run(Cli::parse()).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("{e:#}");
            ExitCode::FAILURE
        }
    }
}
