//! Puts the parts together: songs, trackers, listeners and a report every minute.

use std::{
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering::Relaxed},
    },
    time::Duration,
};

use anyhow::{Result, ensure};
use swarmplay_core::js::to_fixed;
use tokio::{
    sync::{OwnedSemaphorePermit, Semaphore, mpsc},
    task::JoinSet,
    time::{MissedTickBehavior, interval},
};

use super::{
    announce::{Offer, follow},
    library::{Library, Song, load_library},
    peer::{Uploads, serve_peer},
    rtc::{Rtc, STUN, check_offer, choose_tls_library},
};
use crate::{config::Config, random};

/// Listeners at the same time. Each has its own sockets and buffers.
const MAX_PEERS: usize = 200;
const REPORT: Duration = Duration::from_secs(60);

pub struct Seeder {
    library: Library,
    trackers: Vec<String>,
    peer_id: [u8; 20],
    rtc: Rtc,
    uploads: Uploads,
    peers: Arc<Semaphore>,
    /// Listeners served since the start.
    served: AtomicU64,
}

impl Seeder {
    pub fn new(
        library: Library,
        trackers: Vec<String>,
        upload_limit: Option<u64>,
        stun: &[&str],
    ) -> Self {
        let mut peer_id = *b"-SP0100-000000000000";
        peer_id[8..].copy_from_slice(&random::token().as_bytes()[..12]);
        Self {
            library,
            trackers,
            peer_id,
            rtc: Rtc::new(stun),
            uploads: Uploads::new(upload_limit),
            peers: Arc::new(Semaphore::new(MAX_PEERS)),
            served: AtomicU64::new(0),
        }
    }

    pub fn uploaded(&self) -> u64 {
        self.uploads.total.load(Relaxed)
    }

    pub fn served(&self) -> u64 {
        self.served.load(Relaxed)
    }

    /// Seed until the future is dropped, which also ends every connection.
    pub async fn run(self: Arc<Self>) {
        let (offers, mut wanted) = mpsc::channel(64);
        let mut tasks = JoinSet::new();
        for url in &self.trackers {
            let (url, offers, me) = (url.clone(), offers.clone(), self.peer_id);
            let songs: Vec<[u8; 20]> = self.library.keys().copied().collect();
            tasks.spawn(async move { follow(&url, me, &songs, offers).await });
        }
        let mut report = interval(REPORT);
        report.set_missed_tick_behavior(MissedTickBehavior::Delay);
        report.tick().await;
        let mut before = 0;
        loop {
            tokio::select! {
                Some(offer) = wanted.recv() => {
                    let song = self.library.get(&offer.infohash).cloned();
                    // When full, the listener finds another peer or uses the web seed.
                    let place = self.peers.clone().try_acquire_owned();
                    if let (Some(song), Ok(place)) = (song, place) {
                        tasks.spawn(self.clone().serve(offer, song, place));
                    }
                }
                Some(_) = tasks.join_next(), if !tasks.is_empty() => {}
                _ = report.tick() => {
                    let total = self.uploaded();
                    let speed = (total - before) as f64 / 1024.0 / REPORT.as_secs_f64();
                    before = total;
                    println!(
                        "[seeder] {} songs, {} listeners now, {} KiB/s up",
                        self.library.len(),
                        MAX_PEERS - self.peers.available_permits(),
                        to_fixed(speed, 0)
                    );
                }
            }
        }
    }

    async fn serve(self: Arc<Self>, offer: Offer, song: Arc<Song>, _place: OwnedSemaphorePermit) {
        let Offer { sdp, reply, .. } = offer;
        if check_offer(&sdp).is_err() {
            return;
        }
        // Failures are normal here: listeners close tabs and lose connections all the time. They are not
        // logged one by one, and an address is never logged.
        let Ok((answer, mut link)) = self.rtc.answer(sdp).await else { return };
        reply.send(&answer).await;
        let ended = link
            .run(|incoming, outgoing| {
                self.served.fetch_add(1, Relaxed);
                serve_peer(song, self.peer_id, &self.uploads, incoming, outgoing)
            })
            .await;
        drop(ended);
        link.close().await;
    }
}

/// Load the library and seed it until the future is dropped.
pub async fn run_seeder(cfg: &Config) -> Result<()> {
    choose_tls_library();
    let (library, problems) = load_library(cfg)?;
    println!("[seeder] seeding {} tracks from {}", library.len(), cfg.library_dir.display());
    for p in &problems {
        eprintln!("[seeder] not seeded: {p}");
    }
    if library.is_empty() && problems.is_empty() {
        println!(
            "[seeder] the catalog is empty: add licensed songs (catalog/README.md), then run \
             `swarmplay catalog publish`"
        );
    }
    let is_websocket = |t: &String| t.starts_with("ws://") || t.starts_with("wss://");
    let (trackers, others): (Vec<_>, Vec<_>) = cfg.trackers.iter().cloned().partition(is_websocket);
    for t in others {
        eprintln!(
            "[seeder] ignored tracker {t}: browsers can only be reached through ws:// or wss://"
        );
    }
    ensure!(!trackers.is_empty(), "no ws:// or wss:// tracker in TRACKERS");
    Arc::new(Seeder::new(library, trackers, cfg.upload_limit, &STUN)).run().await;
    Ok(())
}
