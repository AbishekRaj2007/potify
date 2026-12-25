//! `swarmplay`: one command line for everything a publisher runs. `docs/rust-port.md` lists the matching
//! `pnpm` scripts.

use std::{path::PathBuf, process::ExitCode};

use anyhow::{Context, Result, bail};
use clap::{Parser, Subcommand};
use swarmplay_seeder::{
    build_catalog::build_catalog,
    butterdb::{self, ButterConfig, http_client},
    catalog_sign::{keygen, sign_catalog},
    config::{Config, find_repo_root, real_env},
    dashboard::{Studio, server::start_dashboard},
    files::read_json,
    relay::start_relay,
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
    /// Open the publisher dashboard, on this machine only
    Dashboard {
        #[arg(long, env = "DASHBOARD_PORT", default_value_t = 3200)]
        port: u16,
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
    /// Check that every song has a license and a source
    Validate {
        /// Another file to check, instead of catalog/seed.json
        file: Option<PathBuf>,
    },
}

fn config() -> Result<Config> {
    let here = std::env::current_dir()?;
    let root = find_repo_root(&here, &real_env).context(
        "run this inside the repository (no catalog/seed.json found), or set SWARMPLAY_ROOT",
    )?;
    Ok(Config::load(&root, &real_env))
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
        Command::Dashboard { port } => {
            let cfg = config()?;
            let store = ButterConfig::load(&cfg.butterdb_file)?;
            let url = start_dashboard(Studio::new(cfg, store, http_client()), port).await?;
            println!("Swarmplay dashboard (this machine only): {url}");
            println!("Open that link once; Ctrl-C stops the dashboard.");
            tokio::signal::ctrl_c().await?;
        }
        Command::Tracker { port } => {
            let at = start_tracker(&format!("0.0.0.0:{port}")).await?;
            println!("tracker listening on ws://localhost:{} (development only)", at.port());
            tokio::signal::ctrl_c().await?;
        }
        Command::Relay { port } => {
            let at = start_relay(&format!("127.0.0.1:{port}")).await?;
            println!("nostr relay (dev only) on ws://localhost:{}", at.port());
            tokio::signal::ctrl_c().await?;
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
