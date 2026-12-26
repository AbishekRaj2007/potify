//! "peer-locality": one song downloaded from a swarm, with and without the locality policy. How long does
//! it take, and how much goes through the TURN relay?
//!
//! The policy is the real core function; the swarm is modelled. Peers are discovered in random order, the
//! downloader holds a limited number of connections, and the rest wait in a queue. A peer let go is offered
//! again by the tracker later. Each second a connected peer sends what its upload and round-trip time
//! allow, and a relayed peer is also held to the relay's cap. Peers leave at random.

use std::collections::VecDeque;

use swarmplay_core::{
    js::{number_to_string, round},
    metrics::percentile,
    peer_locality::{LocalityOptions, PeerLink, PeerPath, peers_to_drop, playback_safe_bps},
};

use crate::{report::row, rng::Rng};

#[derive(Debug, Clone)]
pub struct LocalitySimConfig {
    pub seed: u32,
    /// Downloads simulated, each with a fresh swarm.
    pub downloads: usize,
    /// Peers that hold the song.
    pub peers: usize,
    /// Connections held at once for one song.
    pub slots: usize,
    pub song_bytes: f64,
    pub song_s: f64,
    /// Share of peers on the same network and behind the relay. The rest are direct.
    pub lan_share: f64,
    pub relay_share: f64,
    /// Bytes per second a relayed connection may carry (coturn's `max-bps`).
    pub relay_cap_bps: f64,
    /// Bytes in flight per peer, which bounds the speed at a given round-trip time.
    pub window_bytes: f64,
    /// Chance per second that a connected peer goes away.
    pub leave_rate: f64,
    /// Seconds between policy checks.
    pub check_every_s: usize,
    /// Give up after this many seconds.
    pub max_seconds: usize,
    /// Peers are discovered at random times over this many seconds.
    pub discovery_s: f64,
    /// Seconds until a peer that was let go is offered again. 0 means never.
    pub reoffer_s: usize,
}

impl LocalitySimConfig {
    pub fn new(seed: u32, downloads: usize, peers: usize, song_mb: u32) -> Self {
        Self {
            seed,
            downloads,
            peers,
            slots: 10,
            song_bytes: f64::from(song_mb) * 1_048_576.0,
            song_s: 240.0,
            lan_share: 0.1,
            relay_share: 0.2,
            relay_cap_bps: 65_536.0,
            window_bytes: 256.0 * 1024.0,
            leave_rate: 0.003,
            check_every_s: 5,
            max_seconds: 900,
            discovery_s: 20.0,
            reoffer_s: 60,
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub enum Policy {
    /// Never let a peer go.
    None,
    /// Let relays go once this many close peers deliver.
    MinUseful(usize),
    /// The defaults, and keep relays until close peers deliver twice the playback rate.
    PlaybackGuard,
}

#[derive(Debug, Clone, Copy)]
pub struct LocalityStrategy {
    pub name: &'static str,
    pub policy: Policy,
}

pub const LOCALITY_STRATEGIES: [LocalityStrategy; 3] = [
    LocalityStrategy { name: "first come, first served (before 0044)", policy: Policy::None },
    LocalityStrategy { name: "first version (0044: 2 close peers)", policy: Policy::MinUseful(2) },
    LocalityStrategy {
        name: "current (0045: 4 close peers + playback rate)",
        policy: Policy::PlaybackGuard,
    },
];

#[derive(Debug, Clone, PartialEq)]
pub struct LocalitySimResult {
    pub strategy: &'static str,
    pub finished_pct: f64,
    /// Downloads where playback, started at 5%, caught up with the download at least once.
    pub stalled_pct: f64,
    /// Seconds to the whole song.
    pub done_p50: Option<f64>,
    pub done_p95: Option<f64>,
    pub relay_kb_per_download: f64,
    pub lan_pct: f64,
    pub direct_pct: f64,
    pub relay_pct: f64,
    /// Peers let go per download.
    pub drops_per_download: f64,
}

struct Peer {
    path: PeerPath,
    rtt_ms: f64,
    /// Bytes per second it can send us.
    rate: f64,
    gone: bool,
    /// Second at which the tracker tells us about it.
    known_at: f64,
    /// Bytes it sent in total, and in this second.
    got: f64,
    now: f64,
}

fn make_peer(rng: &mut Rng, cfg: &LocalitySimConfig) -> Peer {
    let r = rng.unit();
    let path = if r < cfg.lan_share {
        PeerPath::Lan
    } else if r < cfg.lan_share + cfg.relay_share {
        PeerPath::Relay
    } else {
        PeerPath::Direct
    };
    let lan = path == PeerPath::Lan;
    let mut rtt_ms = if lan { rng.range(1.0, 10.0) } else { rng.range(20.0, 250.0) };
    if path == PeerPath::Relay {
        rtt_ms += rng.range(40.0, 150.0);
    }
    // What one peer gives one downloader: its throttled upload, shared with the others it serves. A peer on
    // the same network is not held back by an internet uplink.
    let upload = if lan { rng.range(1e6, 4e6) } else { rng.range(2e4, 2.5e5) };
    let cap = if path == PeerPath::Relay { cfg.relay_cap_bps } else { f64::INFINITY };
    let rate = upload.min(cfg.window_bytes / (rtt_ms / 1000.0)).min(cap);
    // Trackers hand out a few peers per announce, so the swarm shows up over the first seconds.
    let known_at = rng.range(0.0, cfg.discovery_s);
    Peer { path, rtt_ms, rate, gone: false, known_at, got: 0.0, now: 0.0 }
}

pub fn run_locality_sim(cfg: &LocalitySimConfig, s: LocalityStrategy) -> LocalitySimResult {
    let options = match s.policy {
        Policy::None => None,
        Policy::MinUseful(min_useful) => Some(LocalityOptions { min_useful, ..Default::default() }),
        Policy::PlaybackGuard => {
            let needed_bps = playback_safe_bps(cfg.song_bytes, cfg.song_s);
            Some(LocalityOptions { needed_bps, ..Default::default() })
        }
    };
    let mut rng = Rng::new(cfg.seed); // the same swarms for every strategy
    let mut times = Vec::new();
    let (mut lan, mut direct, mut relay) = (0.0, 0.0, 0.0);
    let (mut drops, mut stalls) = (0, 0);
    for _ in 0..cfg.downloads {
        let mut swarm: Vec<Peer> = (0..cfg.peers).map(|_| make_peer(&mut rng, cfg)).collect();
        let rolls: Vec<f64> = (0..cfg.max_seconds * cfg.peers).map(|_| rng.unit()).collect();
        // All of these hold indexes into `swarm`.
        let mut queue: VecDeque<usize> = VecDeque::new();
        let mut connected: Vec<usize> = Vec::new();
        let mut come_back: Vec<(usize, usize)> = Vec::new(); // (second, peer)
        let mut have = 0.0;
        let mut t = 0;
        let mut play_start = None;
        let mut stalled = false;
        while t < cfg.max_seconds && have < cfg.song_bytes {
            if play_start.is_none() && have >= 0.05 * cfg.song_bytes {
                play_start = Some(t);
            }
            let played = play_start.map_or(0.0, |p| (t - p) as f64 / cfg.song_s * cfg.song_bytes);
            stalled |= have < played;

            let now = t as f64;
            queue.extend((0..swarm.len()).filter(|i| {
                let known = swarm[*i].known_at;
                known <= now && known > now - 1.0
            }));
            for i in (0..come_back.len()).rev() {
                if come_back[i].0 <= t {
                    let (_, p) = come_back.remove(i);
                    if !swarm[p].gone {
                        queue.push_back(p);
                    }
                }
            }
            while connected.len() < cfg.slots
                && let Some(p) = queue.pop_front()
            {
                connected.push(p);
            }
            for &i in &connected {
                let p = &mut swarm[i];
                p.now = p.rate.min(cfg.song_bytes - have).max(0.0);
                p.got += p.now;
                have += p.now;
                match p.path {
                    PeerPath::Lan => lan += p.now,
                    PeerPath::Relay => relay += p.now,
                    _ => direct += p.now,
                }
            }
            // The same leaving rolls for every strategy, by peer and second.
            connected.retain(|i| {
                swarm[*i].gone |= rolls[t * cfg.peers + i] < cfg.leave_rate;
                !swarm[*i].gone
            });
            if let Some(options) = &options
                && t % cfg.check_every_s == cfg.check_every_s - 1
            {
                let link = |i: &usize| PeerLink {
                    id: format!("p{i}"),
                    path: swarm[*i].path,
                    rtt_ms: Some(swarm[*i].rtt_ms),
                    download_bps: swarm[*i].now,
                    downloaded_bytes: swarm[*i].got,
                };
                let links: Vec<PeerLink> = connected.iter().map(link).collect();
                let drop = peers_to_drop(&links, options);
                drops += drop.len();
                let mut let_go: Vec<usize> = Vec::new();
                connected.retain(|i| {
                    let keep = !drop.contains(&format!("p{i}"));
                    if !keep {
                        let_go.push(*i);
                    }
                    keep
                });
                if cfg.reoffer_s > 0 {
                    come_back.extend(let_go.into_iter().rev().map(|i| (t + cfg.reoffer_s, i)));
                }
            }
            t += 1;
        }
        let finished = have >= cfg.song_bytes;
        if finished {
            times.push(t as f64);
        }
        stalls += usize::from(stalled || !finished);
    }
    let total = if lan + direct + relay > 0.0 { lan + direct + relay } else { 1.0 };
    let tenth = |x: f64| round(10.0 * x) / 10.0;
    let share = |x: f64| round(1000.0 * x / total) / 10.0;
    let of_downloads = |n: usize| round(1000.0 * n as f64 / cfg.downloads as f64) / 10.0;
    LocalitySimResult {
        strategy: s.name,
        finished_pct: of_downloads(times.len()),
        stalled_pct: of_downloads(stalls),
        done_p50: percentile(&times, 50.0),
        done_p95: percentile(&times, 95.0),
        relay_kb_per_download: round(relay / 1024.0 / cfg.downloads as f64),
        lan_pct: share(lan),
        direct_pct: share(direct),
        relay_pct: share(relay),
        drops_per_download: tenth(drops as f64 / cfg.downloads as f64),
    }
}

/// Two song sizes and three swarm sizes, for every strategy: the rows of the results table.
pub fn locality_grid(seed: u32, downloads: usize) -> Vec<(String, LocalitySimResult)> {
    let mut rows = Vec::new();
    for mb in [5, 30] {
        for peers in [4, 8, 20] {
            let cfg = LocalitySimConfig::new(seed, downloads, peers, mb);
            for s in LOCALITY_STRATEGIES {
                rows.push((format!("{mb} MB, {peers} peers"), run_locality_sim(&cfg, s)));
            }
        }
    }
    rows
}

pub fn locality_table(rows: &[(String, LocalitySimResult)]) -> String {
    let n = number_to_string;
    let seconds = |x: Option<f64>| x.map_or("n/a".into(), |x| format!("{} s", n(x)));
    let mut out = "| Song | Strategy | Finished | Playback stalled | Song done p50 | p95 | \
                   Through relay per song | LAN / direct / relay bytes | Peers let go |\n\
                   | --- | --- | --- | --- | --- | --- | --- | --- | --- |"
        .to_owned();
    for (song, r) in rows {
        out.push('\n');
        out += &row(&[
            song.clone(),
            r.strategy.to_owned(),
            format!("{}%", n(r.finished_pct)),
            format!("{}%", n(r.stalled_pct)),
            seconds(r.done_p50),
            seconds(r.done_p95),
            format!("{} KB", n(r.relay_kb_per_download)),
            format!("{}% / {}% / {}%", n(r.lan_pct), n(r.direct_pct), n(r.relay_pct)),
            n(r.drops_per_download),
        ]);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn runs(cfg: &LocalitySimConfig) -> [LocalitySimResult; 3] {
        LOCALITY_STRATEGIES.map(|s| run_locality_sim(cfg, s))
    }

    #[test]
    fn the_policy_moves_bytes_off_the_relay_without_slowing_songs_down() {
        let cfg = LocalitySimConfig::new(7, 120, 20, 5);
        let [before, _, after] = runs(&cfg);
        assert_eq!(before.drops_per_download, 0.0);
        assert!(after.relay_kb_per_download < before.relay_kb_per_download);
        assert!(after.finished_pct >= before.finished_pct);
        assert!(after.done_p50.unwrap() <= before.done_p50.unwrap() + 1.0);
        for r in [&before, &after] {
            assert!((r.lan_pct + r.direct_pct + r.relay_pct - 100.0).abs() < 0.5);
        }
        assert_eq!(runs(&cfg)[2], after, "deterministic");
    }

    #[test]
    fn with_the_playback_guard_a_small_swarm_stalls_no_more_than_without() {
        let [none, _, guarded] = runs(&LocalitySimConfig::new(3, 200, 4, 30));
        assert!(guarded.stalled_pct <= none.stalled_pct + 0.5);
        assert!(guarded.relay_kb_per_download <= none.relay_kb_per_download);
    }

    #[test]
    fn peers_offered_again_soon_are_let_go_again_and_the_saving_holds() {
        let cfg = LocalitySimConfig::new(7, 60, 20, 30);
        let with = |reoffer_s| {
            let cfg = LocalitySimConfig { reoffer_s, ..cfg.clone() };
            run_locality_sim(&cfg, LOCALITY_STRATEGIES[2])
        };
        let (never, fast, usual) = (with(0), with(5), with(60));
        assert!(fast.drops_per_download > never.drops_per_download);
        assert!(fast.relay_kb_per_download < runs(&cfg)[0].relay_kb_per_download);
        assert!((usual.relay_kb_per_download - never.relay_kb_per_download).abs() < 20.0);
    }
}
