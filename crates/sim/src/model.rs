//! A minute-by-minute model of the swarm. It uses the real core logic: `CacheManager` (caps and eviction),
//! the presence and replica rules, and the replica controller. What is modelled is the network: uplink
//! capacity, churn, NAT reachability and latency. Numbers from here are model outputs, not measurements.

use std::{
    collections::HashSet,
    sync::{
        Arc,
        atomic::{AtomicI64, Ordering::Relaxed},
    },
};

use swarmplay_core::{
    availability::TrackRequest,
    cache::{CacheManager, CacheOptions, MemoryCacheStorage},
    metrics::percentile,
    presence::{PresenceInputs, PresencePayload, replica_counts},
    replica::{Assignment, ReplicaPolicy, ReplicaTickStore, ReplicaTrack, run_replica_tick},
    settings::EvictionPolicy,
    types::Pool,
};

use crate::rng::{Rng, Zipf};

/// 128 kbps AAC is about 16 KB/s.
const BITRATE_BPS: f64 = 16_000.0;
/// How often the replica controller runs and availability is sampled, in minutes.
const TICK_MIN: usize = 5;

#[derive(Debug, Clone)]
pub struct SimTrack {
    pub infohash: String,
    pub id: String,
    pub size_bytes: u64,
    pub duration_s: u64,
    pub play_count: u64,
    /// A durable HTTP copy exists (seeder or web seed).
    pub has_backup: bool,
    pub uploader_id: Option<String>,
}

#[derive(Debug, Clone)]
pub struct SimNode {
    pub join_min: usize,
    /// Online windows in minutes: [start, end).
    pub sessions: Vec<(usize, usize)>,
    pub uplink_bps: f64,
    pub nat_restricted: bool,
    pub cap_bytes: u64,
    pub donate_bytes: u64,
    /// Chance per online minute to start listening to something.
    pub listen_per_min: f64,
    /// Fraction of online time in which the tab is visible and can seed.
    pub visible_fraction: f64,
}

/// At `at_min`, this fraction of the nodes try to play one song.
#[derive(Debug, Clone)]
pub struct Burst {
    pub at_min: usize,
    pub track: usize,
    pub fraction: f64,
    pub spread_min: usize,
}

#[derive(Debug, Clone)]
pub struct SimConfig {
    pub seed: u32,
    pub duration_min: usize,
    pub tracks: Vec<SimTrack>,
    pub nodes: Vec<SimNode>,
    pub seeder_online: bool,
    /// Replica controller on or off, for comparison runs.
    pub controller: bool,
    /// Share of pairs behind strict NATs that a TURN relay can still connect.
    pub turn_success: f64,
    pub burst: Option<Burst>,
    /// The uploader is node 0. It holds every song from the start and leaves for good at this minute.
    pub uploader_leaves_at: Option<usize>,
    /// Playback bitrate in bytes per second.
    pub bitrate_bps: Option<f64>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct SimResult {
    pub plays: usize,
    pub failed_plays: usize,
    pub stalls: u64,
    pub cache_bytes: f64,
    pub peer_bytes: f64,
    pub webseed_bytes: f64,
    pub peer_offload_pct: Option<f64>,
    pub availability_pct: f64,
    /// Availability of the songs whose replica target was met when the uploader left.
    pub availability_target_met_pct: Option<f64>,
    pub ttfa_p50: Option<f64>,
    pub ttfa_p95: Option<f64>,
    pub cache_hit_rate: Option<f64>,
    pub controller_assignments: usize,
    pub mailbox_evicted: usize,
    pub max_cache_usage_ratio: f64,
    pub peak_online: usize,
}

struct Load {
    until: usize,
    bps: f64,
}

struct Node {
    id: usize,
    spec: SimNode,
    cache: CacheManager<MemoryCacheStorage>,
    /// Uplink committed right now, in bytes per second.
    load: f64,
    loads: Vec<Load>,
    /// Songs the controller asked for: (minute it is done, track).
    pending: Vec<(usize, usize)>,
    gone: bool,
}

impl Node {
    fn online(&self, minute: usize) -> bool {
        !self.gone && self.spec.sessions.iter().any(|(a, b)| (*a..*b).contains(&minute))
    }

    /// Online with a visible tab. "Visible" is a fixed hash of the node and minute, so it does not use up
    /// random numbers.
    fn can_seed(&self, minute: usize) -> bool {
        let h = (self.id as u32 + 1).wrapping_mul(2_654_435_761)
            ^ (minute as u32 + 1).wrapping_mul(40_503);
        self.online(minute) && f64::from(h) / 4_294_967_296.0 < self.spec.visible_fraction
    }

    fn spare_uplink(&self) -> f64 {
        (self.spec.uplink_bps - self.load).max(0.0)
    }

    /// Download a song into the cache. It may not fit, and then it is simply not kept.
    fn store(&mut self, t: &SimTrack, pool: Pool) {
        if self.cache.reserve(&t.infohash, t.size_bytes, pool).is_ok() {
            let _ = self.cache.mark_complete(&t.infohash, None);
        }
    }

    fn presence(&self, minute: usize, now: i64) -> PresencePayload {
        let inputs = PresenceInputs {
            online: true,
            tab_visible: self.can_seed(minute),
            audio_playing: false,
            seeding_enabled: true,
            save_data: false,
            under_bandwidth_cap: true,
        };
        let donated = self.cache.pool_usage(Pool::Donated);
        PresencePayload {
            device_id: format!("n{}", self.id),
            user_id: Some(format!("u{}", self.id)),
            state: inputs.state(),
            can_serve: inputs.can_serve(),
            holds: self.cache.list().filter(|t| t.complete).map(|t| t.infohash.clone()).collect(),
            free_donated_bytes: self.spec.donate_bytes.saturating_sub(donated),
            online_hours_mask: self.hours_mask(),
            heartbeat_at: now,
        }
    }

    fn hours_mask(&self) -> u32 {
        let minutes = self.spec.sessions.iter().flat_map(|(a, b)| (*a..*b).step_by(30));
        minutes.fold(0, |mask, m| mask | 1 << (m / 60 % 24))
    }
}

/// What the replica controller sees: the catalog, whose cloud copies it may drop.
struct Store<'a> {
    tracks: &'a mut [SimTrack],
    evicted: usize,
}

impl ReplicaTickStore for Store<'_> {
    fn active_tracks(&self) -> Vec<ReplicaTrack> {
        let row = |t: &SimTrack| ReplicaTrack {
            id: t.id.clone(),
            infohash: t.infohash.clone(),
            size_bytes: t.size_bytes,
            play_count: t.play_count,
            uploader_id: t.uploader_id.clone(),
            owner_hours_mask: None,
            has_mailbox: t.has_backup && t.uploader_id.is_some(),
            created_at_ms: 0,
        };
        self.tracks.iter().map(row).collect()
    }

    fn evict_mailbox(&mut self, track: &ReplicaTrack) {
        for t in self.tracks.iter_mut().filter(|t| t.infohash == track.infohash) {
            t.has_backup = false;
        }
        self.evicted += 1;
    }

    fn open_requests(&self) -> Vec<TrackRequest> {
        Vec::new()
    }
    fn write_snapshot(&mut self, _: &str, _: usize) {}
    fn write_assignment(&mut self, _: &str, _: &Assignment) {}
    fn mark_fulfilled(&mut self, _: &TrackRequest) {}
}

struct Sim {
    cfg: SimConfig,
    nodes: Vec<Node>,
    rng: Rng,
    r: SimResult,
    ttfa: Vec<f64>,
    cache_hits: usize,
    /// (observations, available ones), for all songs and for those that met their target.
    seen: (usize, usize),
    target_seen: (usize, usize),
    /// Songs with at least 3 holders besides the uploader, just before it left.
    covered: HashSet<usize>,
}

pub fn run_sim(cfg: SimConfig) -> SimResult {
    let minute = Arc::new(AtomicI64::new(0));
    let nodes = cfg.nodes.iter().enumerate().map(|(id, spec)| {
        let clock = minute.clone();
        let opts = CacheOptions {
            donated_cap_bytes: spec.donate_bytes,
            policy: EvictionPolicy::Scored,
            clock: Arc::new(move || clock.load(Relaxed) * 60_000),
            ..CacheOptions::new(spec.cap_bytes)
        };
        let cache = CacheManager::open(MemoryCacheStorage::default(), opts)
            .expect("in-memory storage does not fail");
        let spec = spec.clone();
        Node { id, spec, cache, load: 0.0, loads: vec![], pending: vec![], gone: false }
    });
    let mut sim = Sim {
        nodes: nodes.collect(),
        rng: Rng::new(cfg.seed),
        cfg,
        r: SimResult::default(),
        ttfa: vec![],
        cache_hits: 0,
        seen: (0, 0),
        target_seen: (0, 0),
        covered: HashSet::new(),
    };
    if sim.cfg.uploader_leaves_at.is_some() {
        for t in &sim.cfg.tracks {
            sim.nodes[0].store(t, Pool::Pinned);
        }
    }
    for m in 0..sim.cfg.duration_min {
        minute.store(m as i64, Relaxed);
        sim.step(m);
    }
    sim.finish()
}

impl Sim {
    fn step(&mut self, m: usize) {
        self.release_uplink_and_finish_donations(m);
        let online: Vec<usize> =
            (0..self.nodes.len()).filter(|i| self.nodes[*i].online(m)).collect();
        self.r.peak_online = self.r.peak_online.max(online.len());

        let popularity = Zipf::new(self.cfg.tracks.len());
        for &n in &online {
            let spec = &self.nodes[n].spec;
            if spec.join_min <= m && self.rng.chance(spec.listen_per_min) {
                let track = popularity.pick(&mut self.rng);
                self.play(n, track, m);
            }
        }
        if let Some(b) = self.cfg.burst.clone()
            && (b.at_min..b.at_min + b.spread_min).contains(&m)
        {
            for &n in &online {
                if self.rng.chance(b.fraction / b.spread_min as f64) {
                    self.play(n, b.track, m);
                }
            }
        }
        if m.is_multiple_of(TICK_MIN) {
            self.controller_and_sampling(m);
        }
        for n in &self.nodes {
            if n.cache.cap_bytes() > 0 {
                let ratio = n.cache.usage_bytes() as f64 / n.cache.cap_bytes() as f64;
                self.r.max_cache_usage_ratio = self.r.max_cache_usage_ratio.max(ratio);
            }
        }
    }

    fn release_uplink_and_finish_donations(&mut self, m: usize) {
        for n in &mut self.nodes {
            let load = &mut n.load;
            n.loads.retain(|l| {
                let busy = l.until > m;
                if !busy {
                    *load -= l.bps;
                }
                busy
            });
            if n.id == 0 && self.cfg.uploader_leaves_at.is_some_and(|at| m >= at) {
                n.gone = true;
            }
            let (done, waiting): (Vec<_>, _) =
                std::mem::take(&mut n.pending).into_iter().partition(|(at, _)| *at <= m);
            n.pending = waiting;
            if n.online(m) {
                for (_, track) in done {
                    n.store(&self.cfg.tracks[track], Pool::Donated);
                }
            }
        }
    }

    /// One listener starts one song.
    fn play(&mut self, n: usize, track: usize, m: usize) {
        self.r.plays += 1;
        self.cfg.tracks[track].play_count += 1;
        let t = &self.cfg.tracks[track];
        let size = t.size_bytes as f64;
        if self.nodes[n].cache.has(&t.infohash) {
            self.cache_hits += 1;
            self.r.cache_bytes += size;
            self.ttfa.push(self.rng.range(10.0, 40.0));
            let _ = self.nodes[n].cache.record_play(&t.infohash);
            return;
        }
        // Reachable replicas: online, allowed to seed, holding the song, and connectable through NAT.
        let restricted = self.nodes[n].spec.nat_restricted;
        let mut peers = Vec::new();
        for (i, p) in self.nodes.iter().enumerate() {
            if i != n
                && p.can_seed(m)
                && p.cache.has(&t.infohash)
                && (!(restricted && p.spec.nat_restricted)
                    || self.rng.chance(self.cfg.turn_success))
            {
                peers.push(i);
            }
        }
        let backup = t.has_backup && self.cfg.seeder_online;
        if !backup && peers.is_empty() {
            self.r.failed_plays += 1;
            return;
        }
        // A little headroom, so playback does not stall.
        let demand = self.cfg.bitrate_bps.unwrap_or(BITRATE_BPS) * 1.25;
        let capacity: f64 = peers.iter().map(|i| self.nodes[*i].spare_uplink()).sum();
        let peer_share = (capacity / demand).min(1.0);
        if !backup && peer_share < 0.95 {
            // Not enough peer uplink, and no web seed to fill the gap.
            self.r.stalls += ((1.0 - peer_share) * 4.0).ceil() as u64;
        }
        self.r.peer_bytes += peer_share * size;
        if backup {
            self.r.webseed_bytes += (1.0 - peer_share) * size;
        }
        // Commit uplink of the chosen peers for the length of the song.
        let mut need = peer_share * demand;
        for i in peers {
            if need <= 0.0 {
                break;
            }
            let p = &mut self.nodes[i];
            let bps = need.min(p.spare_uplink());
            p.load += bps;
            p.loads.push(Load { until: m + t.duration_s.div_ceil(60) as usize, bps });
            need -= bps;
        }
        // The web seed answers fast; starting from peers alone pays for WebRTC signalling and ICE.
        let (min, max) = if backup { (150.0, 600.0) } else { (500.0, 1500.0) };
        self.ttfa.push(self.rng.range(min, max));
        self.nodes[n].store(t, Pool::Hot);
    }

    fn controller_and_sampling(&mut self, m: usize) {
        let now = m as i64 * 60_000;
        let entries: Vec<PresencePayload> =
            self.nodes.iter().filter(|n| n.online(m)).map(|n| n.presence(m, now)).collect();
        if self.cfg.controller {
            let mut store = Store { tracks: &mut self.cfg.tracks, evicted: 0 };
            let tick = run_replica_tick(&mut store, &entries, now, &ReplicaPolicy::default());
            self.r.mailbox_evicted += store.evicted;
            self.r.controller_assignments += tick.assignments.len();
            for a in tick.assignments {
                let track = self.cfg.tracks.iter().position(|t| t.infohash == a.infohash);
                let node =
                    a.device_id[1..].parse::<usize>().ok().and_then(|i| self.nodes.get_mut(i));
                if let (Some(track), Some(n)) = (track, node) {
                    let seconds =
                        self.cfg.tracks[track].size_bytes as f64 / (n.spec.uplink_bps * 4.0);
                    let minutes = (seconds / 60.0).ceil().max(1.0) as usize;
                    n.pending.push((m + minutes + 1, track));
                }
            }
        }
        let counts = replica_counts(&entries, now);
        for (i, t) in self.cfg.tracks.iter().enumerate() {
            let live = counts.contains_key(t.infohash.as_str());
            self.seen.0 += 1;
            self.seen.1 += usize::from(live || (t.has_backup && self.cfg.seeder_online));
            // Phase 7 acceptance: songs with at least 3 holders besides the uploader right before it left
            // must stay available afterwards, without a durable backup.
            let uploader = self.cfg.uploader_leaves_at.map(|_| 0);
            if self.cfg.uploader_leaves_at.is_none_or(|at| m < at) {
                let holds = |n: &&Node| Some(n.id) != uploader && n.cache.has(&t.infohash);
                if self.nodes.iter().filter(holds).count() >= 3 {
                    self.covered.insert(i);
                } else {
                    self.covered.remove(&i);
                }
            } else if self.covered.contains(&i) {
                self.target_seen.0 += 1;
                self.target_seen.1 += usize::from(live);
            }
        }
    }

    fn finish(self) -> SimResult {
        let pct = |(all, good): (usize, usize)| (all > 0).then(|| good as f64 / all as f64 * 100.0);
        let network = self.r.peer_bytes + self.r.webseed_bytes;
        SimResult {
            peer_offload_pct: (network > 0.0).then(|| self.r.peer_bytes / network * 100.0),
            availability_pct: pct(self.seen).unwrap_or(100.0),
            availability_target_met_pct: pct(self.target_seen),
            ttfa_p50: percentile(&self.ttfa, 50.0),
            ttfa_p95: percentile(&self.ttfa, 95.0),
            cache_hit_rate: (self.r.plays > 0)
                .then(|| self.cache_hits as f64 / self.r.plays as f64),
            ..self.r
        }
    }
}
