//! The replica controller's policy and one full pass of it.

use proptest::prelude::*;
use swarmplay_core::{
    availability::TrackRequest, presence::PresencePayload, replica::*, types::PresenceState,
};

const DAY: i64 = 86_400_000;
const NOW: i64 = 50 * DAY;

fn donor(id: &str, holds: &[&str]) -> PresencePayload {
    PresencePayload {
        device_id: id.into(),
        user_id: Some(format!("user-{id}")),
        state: PresenceState::Seeding,
        can_serve: true,
        holds: holds.iter().map(|s| s.to_string()).collect(),
        free_donated_bytes: 100,
        online_hours_mask: 0,
        heartbeat_at: NOW,
    }
}

fn track(id: &str) -> ReplicaTrack {
    ReplicaTrack { id: id.into(), infohash: id.into(), size_bytes: 10, ..Default::default() }
}

fn plan(tracks: &[ReplicaTrack], donors: &[PresencePayload], policy: ReplicaPolicy) -> Vec<String> {
    let donors: Vec<_> = donors.iter().collect();
    let plan = plan_replication(tracks, &donors, NOW, &policy);
    plan.into_iter().map(|a| a.device_id).collect()
}

#[test]
fn targets_grow_with_popularity_from_3_to_10() {
    let p = ReplicaPolicy::default();
    assert_eq!([(0, 1000), (1000, 1000), (5, 0)].map(|(n, m)| p.target_replicas(n, m)), [3, 10, 3]);
}

#[test]
fn asks_donors_with_space_that_are_not_the_owner_or_a_holder() {
    let t = ReplicaTrack { uploader_id: Some("user-d1".into()), ..track("a") };
    let full = PresencePayload { free_donated_bytes: 5, ..donor("d4", &[]) };
    let donors = [donor("d1", &[]), donor("d2", &[]), donor("d3", &["a"]), full];
    assert_eq!(plan(&[t], &donors, ReplicaPolicy::default()), ["d2"]);
}

#[test]
fn prefers_donors_online_at_other_hours_than_the_owner() {
    let (day, night) = (0x00_0fff, 0xff_f000);
    let t = ReplicaTrack { owner_hours_mask: Some(day), ..track("a") };
    let at = |id, mask| PresencePayload { online_hours_mask: mask, ..donor(id, &[]) };
    let one = ReplicaPolicy { min_target: 1, max_target: 1, ..Default::default() };
    assert_eq!(plan(&[t], &[at("same", day), at("night", night)], one), ["night"]);
    assert_eq!((complementarity(night, Some(day)), complementarity(day, Some(day))), (1.0, 0.0));
    assert_eq!(complementarity(day, None), 0.5);
}

#[test]
fn offline_donors_get_nothing() {
    let stale = PresencePayload { heartbeat_at: NOW - 200_000, ..donor("old", &[]) };
    assert!(plan(&[track("a")], &[stale], ReplicaPolicy::default()).is_empty());
}

#[test]
fn a_mailbox_copy_goes_only_with_enough_replicas_and_age() {
    let p = ReplicaPolicy::default();
    assert!(p.can_evict_mailbox(3, 8 * DAY));
    assert!(!p.can_evict_mailbox(2, 30 * DAY) && !p.can_evict_mailbox(9, DAY));
}

proptest! {
    #[test]
    fn never_exceeds_a_donors_limit_or_free_space(sizes in prop::collection::vec(1..=50u64, 1..=20)) {
        let tracks: Vec<_> = (0..)
            .zip(&sizes)
            .map(|(i, s)| ReplicaTrack { size_bytes: *s, play_count: i, ..track(&i.to_string()) })
            .collect();
        let donors = [("x", 60), ("y", 30)]
            .map(|(id, free)| PresencePayload { free_donated_bytes: free, ..donor(id, &[]) });
        let plan = plan_replication(&tracks, &donors.iter().collect::<Vec<_>>(), NOW, &ReplicaPolicy::default());
        for d in &donors {
            let mine: Vec<_> = plan.iter().filter(|a| a.device_id == d.device_id).collect();
            let bytes: u64 = mine.iter().map(|a| sizes[a.infohash.parse::<usize>().unwrap()]).sum();
            prop_assert!(mine.len() <= 3 && bytes <= d.free_donated_bytes);
        }
    }

    #[test]
    fn targets_stay_in_range(plays in 0..1_000_000u64, most in 0..1_000_000u64) {
        let t = ReplicaPolicy::default().target_replicas(plays, plays.max(most));
        prop_assert!((3..=10).contains(&t));
    }
}

// ---- a full pass ----

#[derive(Default)]
struct Store {
    tracks: Vec<ReplicaTrack>,
    requests: Vec<TrackRequest>,
    snapshots: Vec<(String, usize)>,
    messages: Vec<String>,
    fulfilled: Vec<String>,
    evicted: Vec<String>,
}

impl ReplicaTickStore for Store {
    fn active_tracks(&self) -> Vec<ReplicaTrack> {
        self.tracks.clone()
    }
    fn open_requests(&self) -> Vec<TrackRequest> {
        self.requests.clone()
    }
    fn write_snapshot(&mut self, id: &str, seeders: usize) {
        self.snapshots.push((id.into(), seeders));
    }
    fn write_assignment(&mut self, user: &str, _: &Assignment) {
        self.messages.push(user.into());
    }
    fn mark_fulfilled(&mut self, r: &TrackRequest) {
        self.fulfilled.push(r.track_id.clone());
    }
    fn evict_mailbox(&mut self, t: &ReplicaTrack) {
        self.evicted.push(t.id.clone());
    }
}

fn uploaded(id: &str) -> ReplicaTrack {
    ReplicaTrack { uploader_id: Some("owner".into()), has_mailbox: true, ..track(id) }
}

fn tick(store: &mut Store, presence: &[PresencePayload]) -> ReplicaTickResult {
    run_replica_tick(store, presence, NOW, &ReplicaPolicy::default())
}

#[test]
fn counts_peers_only_and_asks_donors_for_the_missing_copies() {
    let mut s = Store { tracks: vec![uploaded("a")], ..Default::default() };
    let presence =
        [donor("d1", &["a"]), donor("d2", &[]), donor("d3", &[]), donor("seeder:1", &["a"])];
    let r = tick(&mut s, &presence);
    assert_eq!(s.snapshots, [("a".into(), 1)], "the seeder is a backup, not a replica");
    assert_eq!(s.messages, ["user-d2", "user-d3"]);
    assert_eq!((r.snapshots, r.assignments.len()), (1, 2));
}

#[test]
fn does_not_message_anonymous_devices() {
    let mut s = Store { tracks: vec![uploaded("a")], ..Default::default() };
    let anon = PresencePayload { user_id: None, ..donor("anon", &[]) };
    assert!(tick(&mut s, &[anon]).assignments.is_empty() && s.messages.is_empty());
}

#[test]
fn drops_old_mailbox_copies_but_never_the_base_librarys() {
    let young = ReplicaTrack { created_at_ms: NOW - DAY, ..uploaded("young") };
    let base = ReplicaTrack { uploader_id: None, ..uploaded("base") };
    let mut s = Store { tracks: vec![uploaded("old"), young, base], ..Default::default() };
    let holds = ["old", "young", "base"];
    let r = tick(&mut s, &["d1", "d2", "d3"].map(|id| donor(id, &holds)));
    assert_eq!((s.evicted, r.mailbox_evicted), (vec!["old".into()], vec!["old".into()]));
}

#[test]
fn marks_requests_fulfilled_once_someone_holds_the_song() {
    let request = TrackRequest {
        track_id: "a".into(),
        infohash: "a".into(),
        requester_id: "me".into(),
        fulfilled: false,
    };
    let tracks = vec![ReplicaTrack { has_mailbox: false, ..uploaded("a") }];
    let mut s = Store { tracks, requests: vec![request], ..Default::default() };
    assert_eq!(tick(&mut s, &[donor("d1", &[])]).fulfilled_requests, 0);
    tick(&mut s, &[donor("seeder:1", &["a"])]);
    tick(&mut s, &[donor("d1", &["a"])]);
    assert_eq!(s.fulfilled, ["a", "a"]);
}
