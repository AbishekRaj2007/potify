//! The scripted situations the model runs.

use clap::ValueEnum;
use swarmplay_core::js;

use crate::{
    model::{Burst, SimConfig, SimNode, SimTrack},
    rng::Rng,
};

const MB: f64 = 1024.0 * 1024.0;
const DAY_MIN: usize = 1440;

#[derive(Debug, Clone, Copy, PartialEq, Eq, ValueEnum)]
pub enum Scenario {
    /// One user: only the seeder and the web seed.
    ColdStart,
    /// Users trickle in over the first half.
    GrowingSwarm,
    /// The uploader leaves and nothing is backed up, so replicas alone must carry its songs.
    UploaderLeaves,
    /// 80% of the nodes want the same song within 10 minutes.
    PopularBurst,
    /// Small caps and many songs: eviction runs all the time.
    CachePressure,
}

impl Scenario {
    pub fn name(self) -> &'static str {
        match self {
            Self::ColdStart => "cold-start",
            Self::GrowingSwarm => "growing-swarm",
            Self::UploaderLeaves => "uploader-leaves",
            Self::PopularBurst => "popular-burst",
            Self::CachePressure => "cache-pressure",
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct ScenarioOptions {
    pub nodes: usize,
    pub seed: u32,
    /// Simulated hours.
    pub hours: usize,
    /// Song size in MB. The default is 1.2 (128 kbps AAC); a FLAC song is about 30.
    pub track_mb: Option<f64>,
    /// Playback bitrate. The default is 128; FLAC is about 900.
    pub bitrate_kbps: Option<f64>,
}

fn make_tracks(count: usize, backup: bool, size_mb: f64) -> Vec<SimTrack> {
    let track = |i: usize| SimTrack {
        infohash: format!("{:040x}", i + 1),
        id: format!("t{i}"),
        size_bytes: js::round(size_mb * MB) as u64,
        duration_s: 75 + (i as u64 % 5) * 20,
        play_count: 0,
        has_backup: backup,
        uploader_id: None,
    };
    (0..count).map(track).collect()
}

/// When a listener is online.
#[derive(Clone, Copy, PartialEq)]
enum Habit {
    /// A few windows per day of 20 to 180 minutes.
    Casual,
    /// Two long daily windows: a desktop left open.
    Regular,
    Always,
}

struct NodeOptions {
    /// Nodes join evenly over this many minutes.
    join_spread_min: usize,
    cap_mb: u64,
    donate_mb: u64,
    habit: Habit,
    listen_per_min: f64,
}

const LISTENER: NodeOptions = NodeOptions {
    join_spread_min: 0,
    cap_mb: 500,
    donate_mb: 100,
    habit: Habit::Casual,
    listen_per_min: 1.0 / 25.0,
};

fn sessions(rng: &mut Rng, hours: usize, habit: Habit) -> Vec<(usize, usize)> {
    let total = hours * 60;
    if habit == Habit::Always {
        return vec![(0, total)];
    }
    let mut out = Vec::new();
    let time_zone = rng.int(0, 23) * 60;
    for day in (0..).map(|d| d * DAY_MIN).take_while(|d| *d < total + DAY_MIN) {
        let regular = habit == Habit::Regular;
        let windows = if regular { 2 } else { rng.int(1, 3) };
        for i in 0..windows {
            let offset = if regular { i * 720 + rng.int(0, 120) } else { rng.int(0, 1000) };
            let start = day + (time_zone + offset) % DAY_MIN;
            let length = if regular { rng.int(180, 300) } else { rng.int(20, 180) };
            out.push((start, start + length));
        }
    }
    out.retain(|(start, _)| *start < total);
    out
}

fn make_nodes(rng: &mut Rng, n: usize, hours: usize, o: &NodeOptions) -> Vec<SimNode> {
    let node = |id: usize| {
        let share = id as f64 / n.saturating_sub(1).max(1) as f64;
        let join = js::round(share * o.join_spread_min as f64) as usize;
        let mut sessions: Vec<_> = sessions(rng, hours, o.habit)
            .into_iter()
            .map(|(a, b)| (a.max(join), b.max(join)))
            .collect();
        sessions.retain(|(a, b)| b > a);
        SimNode {
            join_min: join,
            sessions,
            // Throttled home uplinks: 64 KB/s to 1 MB/s.
            uplink_bps: js::round(rng.range(64.0, 1024.0) * 1024.0),
            // 15 to 20% of peers need a TURN relay (`plan.md`).
            nat_restricted: rng.chance(0.18),
            cap_bytes: o.cap_mb * 1024 * 1024,
            donate_bytes: o.donate_mb * 1024 * 1024,
            listen_per_min: o.listen_per_min,
            visible_fraction: 0.75,
        }
    };
    (0..n).map(node).collect()
}

pub fn build_scenario(scenario: Scenario, o: ScenarioOptions) -> SimConfig {
    let mut rng = Rng::new(o.seed);
    let minutes = o.hours * 60;
    let nodes = if scenario == Scenario::ColdStart { 1 } else { o.nodes };
    let mut make = |opts: NodeOptions| make_nodes(&mut rng, nodes, o.hours, &opts);
    let base = SimConfig {
        seed: o.seed,
        duration_min: minutes,
        tracks: make_tracks(50, true, o.track_mb.unwrap_or(1.2)),
        nodes: Vec::new(),
        seeder_online: true,
        controller: true,
        turn_success: 0.35,
        burst: None,
        uploader_leaves_at: None,
        bitrate_bps: o.bitrate_kbps.map(|k| js::round(k * 1000.0 / 8.0)),
    };
    match scenario {
        Scenario::ColdStart => SimConfig {
            nodes: make(NodeOptions {
                habit: Habit::Always,
                listen_per_min: 1.0 / 8.0,
                ..LISTENER
            }),
            ..base
        },
        Scenario::GrowingSwarm => SimConfig {
            nodes: make(NodeOptions { join_spread_min: minutes / 2, ..LISTENER }),
            ..base
        },
        Scenario::UploaderLeaves => {
            let mut tracks = make_tracks(30, false, o.track_mb.unwrap_or(1.2));
            tracks[0].uploader_id = Some("u0".into());
            let mut nodes =
                make(NodeOptions { habit: Habit::Regular, listen_per_min: 1.0 / 15.0, ..LISTENER });
            nodes[0].sessions = vec![(0, minutes)];
            SimConfig {
                tracks,
                nodes,
                seeder_online: false,
                uploader_leaves_at: Some(js::round(minutes as f64 / 4.0) as usize),
                ..base
            }
        }
        Scenario::PopularBurst => SimConfig {
            nodes: make(NodeOptions {
                habit: Habit::Always,
                listen_per_min: 1.0 / 40.0,
                ..LISTENER
            }),
            burst: Some(Burst {
                at_min: js::round(minutes as f64 / 3.0) as usize,
                track: 7,
                fraction: 0.8,
                spread_min: 10,
            }),
            ..base
        },
        Scenario::CachePressure => SimConfig {
            tracks: make_tracks(120, true, o.track_mb.unwrap_or(4.0)),
            nodes: make(NodeOptions {
                cap_mb: 20,
                donate_mb: 8,
                habit: Habit::Always,
                listen_per_min: 1.0 / 6.0,
                ..LISTENER
            }),
            ..base
        },
    }
}
