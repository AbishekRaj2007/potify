//! `CacheManager`: the TypeScript cases, and the invariants over 10,000 random operation sequences.

use std::{
    collections::HashSet,
    sync::{
        Arc, Mutex,
        atomic::{AtomicI64, Ordering},
    },
};

use proptest::prelude::*;
use swarmplay_core::{
    cache::{
        CacheError, CacheManager, CacheOptions, CacheStorage, MemoryCacheStorage, StorageError,
    },
    settings::EvictionPolicy,
    types::{INCOMPLETE_PURGE_MS, LocalTrack, Pool},
};

const MB: u64 = 1024 * 1024;

fn h(n: u32) -> String {
    format!("{n:040x}")
}

struct Rig {
    cm: CacheManager<MemoryCacheStorage>,
    storage: MemoryCacheStorage,
    time: Arc<AtomicI64>,
}

impl Rig {
    fn new(cap: u64, donated: u64, policy: EvictionPolicy) -> Self {
        let time = Arc::new(AtomicI64::new(1_000_000));
        let clock = time.clone();
        let storage = MemoryCacheStorage::default();
        let opts = CacheOptions {
            donated_cap_bytes: donated,
            policy,
            clock: Arc::new(move || clock.load(Ordering::Relaxed)),
            ..CacheOptions::new(cap)
        };
        Self { cm: CacheManager::open(storage.clone(), opts).unwrap(), storage, time }
    }

    fn advance(&self, ms: i64) {
        self.time.fetch_add(ms, Ordering::Relaxed);
    }

    /// Reserve and finish a song.
    fn cache(&mut self, n: u32, size: u64, pool: Pool) {
        self.cm.reserve(&h(n), size, pool).unwrap();
        self.cm.mark_complete(&h(n), None).unwrap();
    }
}

fn rig(cap: u64) -> Rig {
    Rig::new(cap, 0, EvictionPolicy::Lru)
}

#[test]
fn reserves_completes_and_reports_usage() {
    let mut r = rig(100 * MB);
    r.cm.reserve(&h(1), 10 * MB, Pool::Hot).unwrap();
    assert!(!r.cm.has(&h(1)), "an incomplete song is not playable from the cache");
    r.cm.mark_complete(&h(1), None).unwrap();
    assert!(r.cm.has(&h(1)));
    assert_eq!(r.cm.usage_bytes(), 10 * MB);
}

#[test]
fn a_finished_size_can_only_shrink_the_reservation() {
    let mut r = rig(100 * MB);
    r.cm.reserve(&h(1), 10 * MB, Pool::Hot).unwrap();
    r.cm.mark_complete(&h(1), Some(50 * MB)).unwrap();
    assert_eq!(r.cm.usage_bytes(), 10 * MB);
    r.cm.mark_complete(&h(1), Some(4 * MB)).unwrap();
    assert_eq!(r.cm.usage_bytes(), 4 * MB);
}

#[test]
fn evicts_the_least_recently_played_hot_track() {
    let mut r = rig(30 * MB);
    for n in 1..=3 {
        r.cache(n, 10 * MB, Pool::Hot);
        r.advance(1000);
    }
    r.cm.record_play(&h(1)).unwrap();
    assert_eq!(r.cm.reserve(&h(4), 10 * MB, Pool::Hot), Ok(vec![h(2)]));
}

#[test]
fn never_evicts_pinned_and_a_failed_reserve_changes_nothing() {
    let mut r = rig(20 * MB);
    r.cm.reserve(&h(1), 10 * MB, Pool::Pinned).unwrap();
    r.cache(2, 10 * MB, Pool::Hot);
    assert_eq!(r.cm.reserve(&h(3), 15 * MB, Pool::Hot), Err(CacheError::DoesNotFit));
    assert!(r.cm.get(&h(2)).is_some());
    assert_eq!(r.cm.get(&h(1)).unwrap().pool, Pool::Pinned);
}

#[test]
fn protects_playing_and_next_tracks() {
    let mut r = rig(20 * MB);
    r.cm.reserve(&h(1), 10 * MB, Pool::Hot).unwrap();
    r.cm.reserve(&h(2), 10 * MB, Pool::Hot).unwrap();
    r.cm.set_protected([h(1)]).unwrap();
    assert_eq!(r.cm.reserve(&h(3), 10 * MB, Pool::Hot), Ok(vec![h(2)]));
    assert!(r.cm.get(&h(1)).is_some());
}

#[test]
fn lowering_the_cap_from_300_mb_cached_evicts_down_to_100_mb_and_keeps_pinned() {
    let mut r = rig(400 * MB);
    for i in 0..30 {
        r.cache(i, 10 * MB, if i < 5 { Pool::Pinned } else { Pool::Hot });
    }
    assert_eq!(r.cm.usage_bytes(), 300 * MB);
    r.cm.set_cap(100 * MB, 0).unwrap();
    assert!(r.cm.usage_bytes() <= 100 * MB);
    assert!((0..5).all(|i| r.cm.get(&h(i)).unwrap().pool == Pool::Pinned));
}

#[test]
fn refuses_a_cap_below_the_pinned_bytes() {
    let mut r = rig(100 * MB);
    r.cm.reserve(&h(1), 60 * MB, Pool::Pinned).unwrap();
    assert_eq!(r.cm.set_cap(50 * MB, 0), Err(CacheError::PinnedExceedsCap));
    assert_eq!(r.cm.cap_bytes(), 100 * MB);
}

#[test]
fn donated_pool_has_its_own_budget_and_never_evicts_the_listeners_songs() {
    let mut r = Rig::new(100 * MB, 20 * MB, EvictionPolicy::Lru);
    r.cache(1, 90 * MB, Pool::Hot);
    assert_eq!(r.cm.reserve(&h(2), 20 * MB, Pool::Donated), Err(CacheError::DoesNotFit));
    assert!(r.cm.get(&h(1)).is_some());
    r.cm.remove(&h(1)).unwrap();
    r.cm.reserve(&h(2), 15 * MB, Pool::Donated).unwrap();
    assert_eq!(r.cm.reserve(&h(3), 15 * MB, Pool::Donated), Ok(vec![h(2)]));
    assert_eq!(r.cm.reserve(&h(4), 21 * MB, Pool::Donated), Err(CacheError::DonationBudget));
    assert!(r.cm.pool_usage(Pool::Donated) <= 20 * MB);
}

#[test]
fn purges_incomplete_downloads_older_than_a_day() {
    let mut r = rig(100 * MB);
    r.cm.reserve(&h(1), MB, Pool::Hot).unwrap();
    r.cache(2, MB, Pool::Hot);
    r.advance(INCOMPLETE_PURGE_MS + 1);
    assert_eq!(r.cm.purge_stale().unwrap(), [h(1)]);
    assert!(r.cm.get(&h(2)).is_some());
}

#[test]
fn reserving_a_cached_song_as_pinned_upgrades_it_and_unpin_makes_it_hot() {
    let mut r = rig(100 * MB);
    r.cache(1, MB, Pool::Hot);
    r.cm.reserve(&h(1), MB, Pool::Pinned).unwrap();
    assert_eq!(r.cm.get(&h(1)).unwrap().pool, Pool::Pinned);
    assert!(r.cm.has(&h(1)), "still complete");
    r.cm.unpin(&h(1)).unwrap();
    assert_eq!(r.cm.get(&h(1)).unwrap().pool, Pool::Hot);
    assert_eq!(r.cm.pin(&h(9)), Err(CacheError::NotFound));
}

#[test]
fn asking_again_only_promotes_and_a_playing_song_is_never_donated() {
    let mut r = Rig::new(100 * MB, 50 * MB, EvictionPolicy::Lru);
    let pool = |r: &Rig, n| r.cm.get(&h(n)).unwrap().pool;
    r.cache(1, MB, Pool::Donated);
    r.cm.reserve(&h(1), MB, Pool::Hot).unwrap();
    assert_eq!(pool(&r, 1), Pool::Hot);
    r.cm.reserve(&h(1), MB, Pool::Donated).unwrap();
    assert_eq!(pool(&r, 1), Pool::Hot);
    r.cm.set_protected([h(2)]).unwrap();
    r.cm.reserve(&h(2), MB, Pool::Donated).unwrap();
    assert_eq!(pool(&r, 2), Pool::Hot);
}

#[test]
fn survives_a_reload() {
    let mut r = rig(100 * MB);
    r.cache(1, MB, Pool::Pinned);
    let again = CacheManager::open(r.storage.clone(), CacheOptions::new(100 * MB)).unwrap();
    assert!(again.has(&h(1)));
}

/// Storage whose writes fail, like a full disk.
struct FullDisk;
impl CacheStorage for FullDisk {
    fn load_index(&self) -> Result<Vec<LocalTrack>, StorageError> {
        Ok(vec![])
    }
    fn save(&mut self, _: &LocalTrack) -> Result<(), StorageError> {
        Err(StorageError("disk full".into()))
    }
    fn remove(&mut self, _: &str) -> Result<(), StorageError> {
        Ok(())
    }
}

#[test]
fn a_failed_write_is_reported_and_leaves_no_phantom_row() {
    let mut cm = CacheManager::open(FullDisk, CacheOptions::new(100 * MB)).unwrap();
    assert!(matches!(cm.reserve(&h(1), MB, Pool::Hot), Err(CacheError::Storage(_))));
    assert!(cm.get(&h(1)).is_none());
}

// ---- invariants (CLAUDE.md: these must be property-tested) ----

#[derive(Debug, Clone)]
enum Op {
    Reserve(u32, u64, Pool),
    Complete(u32),
    Play(u32),
    Pin(u32),
    Unpin(u32),
    Remove(u32),
    SetCap(u64, u64),
    Protect(Vec<u32>),
    Advance(i64),
    Purge,
    Clear,
}

fn op() -> impl Strategy<Value = Op> {
    let id = 0..15u32;
    let pool = prop_oneof![1 => Just(Pool::Pinned), 2 => Just(Pool::Hot), 1 => Just(Pool::Donated)];
    prop_oneof![
        6 => (id.clone(), 0..=40u64, pool).prop_map(|(i, s, p)| Op::Reserve(i, s, p)),
        3 => id.clone().prop_map(Op::Complete),
        3 => id.clone().prop_map(Op::Play),
        2 => id.clone().prop_map(Op::Pin),
        2 => id.clone().prop_map(Op::Unpin),
        1 => id.clone().prop_map(Op::Remove),
        2 => (0..=150u64, 0..=60u64).prop_map(|(c, d)| Op::SetCap(c, d)),
        2 => prop::collection::vec(id, 0..=3).prop_map(Op::Protect),
        1 => (0..=2 * INCOMPLETE_PURGE_MS).prop_map(Op::Advance),
        1 => Just(Op::Purge),
        1 => Just(Op::Clear),
    ]
}

fn check(policy: EvictionPolicy, ops: Vec<Op>) -> Result<(), TestCaseError> {
    let mut r = Rig::new(100 * MB, 30 * MB, policy);
    let mut protected: HashSet<String> = HashSet::new();
    for op in ops {
        let held = |keep: &dyn Fn(&LocalTrack) -> bool| -> Vec<String> {
            r.cm.list().filter(|t| keep(t)).map(|t| t.infohash.clone()).collect()
        };
        let pinned_before = held(&|t| t.pool == Pool::Pinned);
        let protected_before = held(&|t| protected.contains(&t.infohash));
        let removes = matches!(op, Op::Remove(_));
        let unpins = matches!(op, Op::Unpin(_));
        // Refusals are fine; what must hold is the state afterwards.
        match op {
            Op::Reserve(i, size, pool) => drop(r.cm.reserve(&h(i), size * MB, pool)),
            Op::Complete(i) => drop(r.cm.mark_complete(&h(i), None)),
            Op::Play(i) => drop(r.cm.record_play(&h(i))),
            Op::Pin(i) => drop(r.cm.pin(&h(i))),
            Op::Unpin(i) => drop(r.cm.unpin(&h(i))),
            Op::Remove(i) => drop(r.cm.remove(&h(i))),
            Op::SetCap(cap, donated) => drop(r.cm.set_cap(cap * MB, donated * MB)),
            Op::Protect(ids) => {
                protected = ids.into_iter().map(h).collect();
                r.cm.set_protected(protected.iter().cloned()).unwrap();
            }
            Op::Advance(ms) => r.advance(ms),
            Op::Purge => drop(r.cm.purge_stale()),
            Op::Clear => drop(r.cm.clear_cache()),
        }
        prop_assert!(r.cm.usage_bytes() <= r.cm.cap_bytes(), "usage exceeds the cap");
        prop_assert!(r.cm.pool_usage(Pool::Donated) <= r.cm.donated_budget_bytes());
        if !removes && !unpins {
            for p in &pinned_before {
                prop_assert_eq!(r.cm.get(p).map(|t| t.pool), Some(Pool::Pinned));
            }
        }
        if !removes {
            for p in &protected_before {
                prop_assert!(r.cm.get(p).is_some(), "a protected track disappeared");
            }
        }
        // The index on disk always matches what is in memory.
        let stored = r.storage.load_index().unwrap();
        prop_assert!(stored.iter().eq(r.cm.list()));
    }
    Ok(())
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(10_000))]

    #[test]
    fn invariants_hold_with_the_lru_policy(ops in prop::collection::vec(op(), 1..=40)) {
        check(EvictionPolicy::Lru, ops)?;
    }

    #[test]
    fn invariants_hold_with_the_scored_policy(ops in prop::collection::vec(op(), 1..=40)) {
        check(EvictionPolicy::Scored, ops)?;
    }
}

#[test]
fn threads_sharing_a_cache_cannot_break_the_cap() {
    let shared = Arc::new(Mutex::new(rig(100 * MB).cm));
    std::thread::scope(|s| {
        for t in 0..8u32 {
            let shared = shared.clone();
            s.spawn(move || {
                for i in 0..200 {
                    let mut cm = shared.lock().unwrap();
                    let _ = cm.reserve(&h((t * 7 + i) % 40), u64::from(1 + i % 40) * MB, Pool::Hot);
                    assert!(cm.usage_bytes() <= cm.cap_bytes());
                }
            });
        }
    });
}
