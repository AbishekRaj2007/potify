//! Replica controller: which donors should fetch which songs so that enough copies stay online.
//!
//! The shipped app has no central component to run it, so it is a research model that the simulator drives.

use std::{
    cmp::Reverse,
    collections::{HashMap, HashSet},
};

use crate::{
    availability::{TrackRequest, fulfillable_requests},
    js,
    presence::{PresencePayload, replica_counts},
};

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ReplicaPolicy {
    pub min_target: usize,
    pub max_target: usize,
    /// Most "please fetch" requests handed to one donor per tick.
    pub max_per_donor: usize,
    /// The mailbox (cloud) copy may be dropped only with at least this many healthy replicas...
    pub mailbox_min_replicas: usize,
    /// ...and when it is older than this.
    pub mailbox_min_age_ms: i64,
}

impl Default for ReplicaPolicy {
    fn default() -> Self {
        Self {
            min_target: 3,
            max_target: 10,
            max_per_donor: 3,
            mailbox_min_replicas: 3,
            mailbox_min_age_ms: 7 * 24 * 60 * 60 * 1000,
        }
    }
}

impl ReplicaPolicy {
    /// How many copies a song should have: more for popular ones.
    pub fn target_replicas(&self, play_count: u64, max_play_count: u64) -> usize {
        let popularity = if max_play_count > 0 {
            libm::log1p(play_count as f64) / libm::log1p(max_play_count as f64)
        } else {
            0.0
        };
        let (min, max) = (self.min_target as f64, self.max_target as f64);
        js::round(min + (max - min) * popularity.min(1.0)) as usize
    }

    /// The cloud copy goes only when enough real replicas exist and it is old enough.
    pub fn can_evict_mailbox(&self, healthy_replicas: usize, age_ms: i64) -> bool {
        healthy_replicas >= self.mailbox_min_replicas && age_ms >= self.mailbox_min_age_ms
    }
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct ReplicaTrack {
    pub id: String,
    pub infohash: String,
    pub size_bytes: u64,
    pub play_count: u64,
    pub uploader_id: Option<String>,
    /// UTC hours the owner is usually online, as a 24-bit mask. `None` if unknown.
    pub owner_hours_mask: Option<u32>,
    /// A cloud copy currently backs this song.
    pub has_mailbox: bool,
    pub created_at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Assignment {
    pub device_id: String,
    pub infohash: String,
}

/// 0 to 1: how much of a donor's online time falls outside the owner's, so that together they cover more of
/// the day.
pub fn complementarity(donor_mask: u32, owner_mask: Option<u32>) -> f64 {
    let Some(owner) = owner_mask.filter(|m| *m != 0) else { return 0.5 };
    let donor = donor_mask & 0xff_ffff;
    f64::from((donor & !owner).count_ones()) / f64::from(donor.count_ones().max(1))
}

struct Donor<'a> {
    device: &'a PresencePayload,
    free: u64,
    assigned: usize,
}

/// For each song with too few copies, pick online donors that have space and do not hold it yet. The most
/// under-replicated come first. Donors online at other hours than the owner are preferred, then those with
/// more free space.
pub fn plan_replication(
    tracks: &[ReplicaTrack],
    entries: &[&PresencePayload],
    now: i64,
    policy: &ReplicaPolicy,
) -> Vec<Assignment> {
    let counts = replica_counts(entries.iter().copied(), now);
    let max_play = tracks.iter().map(|t| t.play_count).max().unwrap_or(0);
    let mut donors: Vec<Donor> = entries
        .iter()
        .filter(|e| e.is_replica(now) && e.free_donated_bytes > 0)
        .map(|device| Donor { device, free: device.free_donated_bytes, assigned: 0 })
        .collect();

    let mut deficits: Vec<(usize, &ReplicaTrack)> = tracks
        .iter()
        .map(|t| {
            let have = counts.get(t.infohash.as_str()).copied().unwrap_or(0);
            (policy.target_replicas(t.play_count, max_play).saturating_sub(have), t)
        })
        .filter(|(deficit, _)| *deficit > 0)
        .collect();
    deficits.sort_by_key(|(deficit, t)| {
        (Reverse(*deficit), Reverse(t.play_count), t.infohash.as_str())
    });

    let mut out = Vec::new();
    for (deficit, t) in deficits {
        let mut candidates: Vec<&mut Donor> = donors
            .iter_mut()
            .filter(|d| {
                d.assigned < policy.max_per_donor
                    && d.free >= t.size_bytes
                    && !d.device.holds.contains(&t.infohash)
                    && (t.uploader_id.is_none() || d.device.user_id != t.uploader_id)
            })
            .collect();
        candidates.sort_by(|a, b| {
            let hours = |d: &Donor| complementarity(d.device.online_hours_mask, t.owner_hours_mask);
            hours(b)
                .total_cmp(&hours(a))
                .then(b.device.free_donated_bytes.cmp(&a.device.free_donated_bytes))
                .then_with(|| a.device.device_id.cmp(&b.device.device_id))
        });
        for d in candidates.into_iter().take(deficit) {
            d.assigned += 1;
            d.free -= t.size_bytes;
            out.push(Assignment {
                device_id: d.device.device_id.clone(),
                infohash: t.infohash.clone(),
            });
        }
    }
    out
}

/// Device ids of the always-on seeder start with this. It is a backup and not a peer replica.
pub const SEEDER_DEVICE_PREFIX: &str = "seeder:";

/// Where the controller reads and writes.
pub trait ReplicaTickStore {
    fn active_tracks(&self) -> Vec<ReplicaTrack>;
    fn open_requests(&self) -> Vec<TrackRequest>;
    fn write_snapshot(&mut self, track_id: &str, seeders: usize);
    /// Must skip an assignment that is already open for the same device and song.
    fn write_assignment(&mut self, user_id: &str, assignment: &Assignment);
    fn mark_fulfilled(&mut self, request: &TrackRequest);
    fn evict_mailbox(&mut self, track: &ReplicaTrack);
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ReplicaTickResult {
    pub snapshots: usize,
    pub assignments: Vec<Assignment>,
    pub fulfilled_requests: usize,
    pub mailbox_evicted: Vec<String>,
}

/// One pass of the controller:
/// 1. count the live replicas of every song
/// 2. ask donors to fetch songs with too few copies
/// 3. mark requests fulfilled when their song has a holder
/// 4. drop cloud copies that enough old replicas make unnecessary
pub fn run_replica_tick(
    store: &mut impl ReplicaTickStore,
    presence: &[PresencePayload],
    now: i64,
    policy: &ReplicaPolicy,
) -> ReplicaTickResult {
    let (seeders, peers): (Vec<&PresencePayload>, Vec<_>) =
        presence.iter().partition(|e| e.device_id.starts_with(SEEDER_DEVICE_PREFIX));
    let tracks = store.active_tracks();
    let counts = replica_counts(peers.iter().copied(), now);
    let count = |t: &ReplicaTrack| counts.get(t.infohash.as_str()).copied().unwrap_or(0);
    for t in &tracks {
        store.write_snapshot(&t.id, count(t));
    }

    let users: HashMap<&str, Option<&str>> =
        peers.iter().map(|e| (e.device_id.as_str(), e.user_id.as_deref())).collect();
    let mut assignments = plan_replication(&tracks, &peers, now, policy);
    // An anonymous device cannot receive a durable message.
    assignments.retain(|a| match users.get(a.device_id.as_str()) {
        Some(Some(user)) => {
            store.write_assignment(user, a);
            true
        }
        _ => false,
    });

    let on_seeder: HashSet<&str> = seeders
        .iter()
        .filter(|e| e.is_replica(now))
        .flat_map(|e| e.holds.iter().map(String::as_str))
        .collect();
    let backed_up = tracks
        .iter()
        .filter(|t| t.has_mailbox || on_seeder.contains(t.infohash.as_str()))
        .map(|t| t.infohash.as_str())
        .collect();
    let requests = store.open_requests();
    let fulfilled = fulfillable_requests(&requests, &counts, &backed_up);
    fulfilled.iter().for_each(|r| store.mark_fulfilled(r));

    // Songs of the base library (no uploader) always keep their cloud copy.
    let spare = tracks.iter().filter(|t| {
        t.has_mailbox
            && t.uploader_id.is_some()
            && policy.can_evict_mailbox(count(t), now - t.created_at_ms)
    });
    let mailbox_evicted = spare
        .map(|t| {
            store.evict_mailbox(t);
            t.id.clone()
        })
        .collect();
    ReplicaTickResult {
        snapshots: tracks.len(),
        assignments,
        fulfilled_requests: fulfilled.len(),
        mailbox_evicted,
    }
}
