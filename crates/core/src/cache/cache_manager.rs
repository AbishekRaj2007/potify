use std::{
    collections::{BTreeMap, HashSet},
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

use thiserror::Error;

use super::{
    cache_storage::{CacheStorage, StorageError},
    eviction::{EvictionRequest, choose_evictions},
    scoring::ScoreConfig,
};
use crate::{
    settings::EvictionPolicy,
    types::{INCOMPLETE_PURGE_MS, LocalTrack, Pool},
};

/// Milliseconds since the epoch. Injected, so tests and the simulator control time.
pub type Clock = Arc<dyn Fn() -> i64 + Send + Sync>;

pub fn system_clock() -> Clock {
    Arc::new(|| SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64))
}

#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum CacheError {
    #[error("The song does not fit in the cache.")]
    DoesNotFit,
    #[error("The donated space is full.")]
    DonationBudget,
    #[error("Saved songs need more space than that.")]
    PinnedExceedsCap,
    #[error("The song is not in the cache.")]
    NotFound,
    #[error(transparent)]
    Storage(#[from] StorageError),
}

#[derive(Clone)]
pub struct CacheOptions {
    /// Total cap in bytes (see `settings::effective_cap`).
    pub cap_bytes: u64,
    /// Budget for the donated pool, inside the total cap.
    pub donated_cap_bytes: u64,
    pub policy: EvictionPolicy,
    pub score_config: ScoreConfig,
    pub clock: Clock,
}

impl CacheOptions {
    pub fn new(cap_bytes: u64) -> Self {
        Self {
            cap_bytes,
            donated_cap_bytes: 0,
            policy: EvictionPolicy::default(),
            score_config: ScoreConfig::default(),
            clock: system_clock(),
        }
    }
}

/// The only writer of cached audio (`CLAUDE.md` rule 4).
///
/// Invariants, all property-tested:
/// - usage never exceeds the cap, where usage also counts the reserved bytes of incomplete downloads
/// - pinned tracks are never evicted
/// - protected tracks (playing or next) are never evicted
/// - the donated pool stays inside its own budget
///
/// An operation that would break one of these (pinning too much, or lowering the cap below what is pinned)
/// is refused and changes nothing.
///
/// Every mutation takes `&mut self`, so two of them can never interleave between "check" and "write". The
/// TypeScript version needs a queue for that; here the borrow checker guarantees it.
pub struct CacheManager<S> {
    storage: S,
    tracks: BTreeMap<String, LocalTrack>,
    protected: HashSet<String>,
    cap: u64,
    donated_cap: u64,
    policy: EvictionPolicy,
    score_config: ScoreConfig,
    clock: Clock,
}

impl<S: CacheStorage> CacheManager<S> {
    /// Load the index from storage, drop stale downloads and enforce the caps.
    pub fn open(storage: S, opts: CacheOptions) -> Result<Self, CacheError> {
        let tracks = storage.load_index()?.into_iter().map(|t| (t.infohash.clone(), t)).collect();
        let mut cache = Self {
            storage,
            tracks,
            protected: HashSet::new(),
            cap: opts.cap_bytes,
            donated_cap: opts.donated_cap_bytes.min(opts.cap_bytes),
            policy: opts.policy,
            score_config: opts.score_config,
            clock: opts.clock,
        };
        cache.purge_stale()?;
        cache.enforce()?;
        Ok(cache)
    }

    // ---- reads ----

    pub fn cap_bytes(&self) -> u64 {
        self.cap
    }

    pub fn donated_budget_bytes(&self) -> u64 {
        self.donated_cap
    }

    pub fn usage_bytes(&self) -> u64 {
        self.bytes_where(|_| true)
    }

    pub fn pool_usage(&self, pool: Pool) -> u64 {
        self.bytes_where(|t| t.pool == pool)
    }

    pub fn get(&self, infohash: &str) -> Option<&LocalTrack> {
        self.tracks.get(infohash)
    }

    /// True only for complete tracks: a partial download cannot be played from the cache.
    pub fn has(&self, infohash: &str) -> bool {
        self.get(infohash).is_some_and(|t| t.complete)
    }

    pub fn list(&self) -> impl Iterator<Item = &LocalTrack> {
        self.tracks.values()
    }

    // ---- mutations ----

    /// Make room for a song and record it as an incomplete download. Returns what was evicted.
    pub fn reserve(
        &mut self,
        infohash: &str,
        size: u64,
        pool: Pool,
    ) -> Result<Vec<String>, CacheError> {
        // A song that is playing or next is never "donated", even if the network asked for it.
        let playing = self.protected.contains(infohash);
        let pool = if pool == Pool::Donated && playing { Pool::Hot } else { pool };
        if let Some(existing) = self.tracks.get(infohash).cloned() {
            // Already reserved or cached. Asking again may only promote (donated, hot, pinned): playing a
            // saved song must not demote it, and a donation must not take over the listener's song.
            let rank = |p| match p {
                Pool::Donated => 0,
                Pool::Hot => 1,
                Pool::Pinned => 2,
            };
            match pool {
                _ if rank(pool) <= rank(existing.pool) => {}
                Pool::Pinned => self.pin_track(existing)?,
                _ => self.save(LocalTrack { pool, ..existing })?,
            }
            return Ok(Vec::new());
        }
        let usage = self.usage_bytes();
        // Check that it can fit before evicting anything, so a failed reserve leaves the cache untouched.
        let (needed, pools): (u64, &[Pool]) = match pool {
            Pool::Donated => {
                // A donation never evicts the listener's own songs and lives inside its own budget.
                let donated = self.pool_usage(Pool::Donated);
                let freeable = self.freeable_bytes(&[Pool::Donated]);
                if donated - freeable + size > self.donated_cap {
                    return Err(CacheError::DonationBudget);
                }
                if usage - freeable + size > self.cap {
                    return Err(CacheError::DoesNotFit);
                }
                let over_budget = (donated + size).saturating_sub(self.donated_cap);
                (over_budget.max((usage + size).saturating_sub(self.cap)), &[Pool::Donated])
            }
            Pool::Hot | Pool::Pinned => {
                if pool == Pool::Pinned && self.untouchable_bytes() + size > self.cap {
                    return Err(CacheError::PinnedExceedsCap);
                }
                if usage - self.freeable_bytes(&[Pool::Hot, Pool::Donated]) + size > self.cap {
                    return Err(CacheError::DoesNotFit);
                }
                ((usage + size).saturating_sub(self.cap), &[Pool::Hot, Pool::Donated])
            }
        };
        let evicted = self.evict(needed, pools)?;
        let now = (self.clock)();
        self.save(LocalTrack {
            infohash: infohash.to_owned(),
            size_bytes: size,
            complete: false,
            pool,
            last_played_at: now,
            play_count: 0,
            added_at: now,
            seeder_count_hint: None,
        })?;
        Ok(evicted)
    }

    /// The download is finished. A smaller real size frees room; a larger one is clamped to the reservation,
    /// so usage cannot silently exceed the cap.
    pub fn mark_complete(
        &mut self,
        infohash: &str,
        actual_size: Option<u64>,
    ) -> Result<(), CacheError> {
        self.edit(infohash, |t| {
            t.complete = true;
            t.size_bytes = t.size_bytes.min(actual_size.unwrap_or(u64::MAX));
        })
    }

    /// Record a play: recency and frequency feed the eviction score.
    pub fn record_play(&mut self, infohash: &str) -> Result<(), CacheError> {
        let now = (self.clock)();
        self.edit(infohash, |t| {
            t.last_played_at = now;
            t.play_count += 1;
        })
    }

    pub fn set_seeder_hint(&mut self, infohash: &str, seeders: u64) -> Result<(), CacheError> {
        self.edit(infohash, |t| t.seeder_count_hint = Some(seeders))
    }

    pub fn pin(&mut self, infohash: &str) -> Result<(), CacheError> {
        let t = self.tracks.get(infohash).cloned().ok_or(CacheError::NotFound)?;
        self.pin_track(t)
    }

    /// Unpinned tracks become hot, so they age out normally.
    pub fn unpin(&mut self, infohash: &str) -> Result<(), CacheError> {
        self.edit(infohash, |t| {
            if t.pool == Pool::Pinned {
                t.pool = Pool::Hot;
            }
        })
    }

    /// Mark what is playing and queued next. A protected donated track becomes hot: the listener is using
    /// it, and a track that cannot be evicted must not sit inside the evictable donation budget.
    pub fn set_protected<I>(&mut self, infohashes: I) -> Result<(), CacheError>
    where
        I: IntoIterator,
        I::Item: Into<String>,
    {
        self.protected = infohashes.into_iter().map(Into::into).collect();
        let donated: Vec<_> = self
            .tracks
            .values()
            .filter(|t| t.pool == Pool::Donated && self.protected.contains(&t.infohash))
            .cloned()
            .collect();
        donated.into_iter().try_for_each(|t| self.save(LocalTrack { pool: Pool::Hot, ..t }))
    }

    pub fn set_policy(&mut self, policy: EvictionPolicy) {
        self.policy = policy;
    }

    /// Change the caps and evict down to them. Refused if the pinned and protected songs alone do not fit.
    pub fn set_cap(&mut self, cap: u64, donated_cap: u64) -> Result<Vec<String>, CacheError> {
        if self.untouchable_bytes() > cap {
            return Err(CacheError::PinnedExceedsCap);
        }
        self.cap = cap;
        self.donated_cap = donated_cap.min(cap);
        self.enforce()
    }

    /// Drop incomplete downloads older than 24 hours.
    pub fn purge_stale(&mut self) -> Result<Vec<String>, CacheError> {
        let now = (self.clock)();
        self.remove_where(|t, protected| {
            !t.complete
                && t.pool != Pool::Pinned
                && now - t.added_at > INCOMPLETE_PURGE_MS
                && !protected
        })
    }

    pub fn remove(&mut self, infohash: &str) -> Result<(), CacheError> {
        if self.tracks.contains_key(infohash) {
            // Storage first: a failed delete must not leave bytes on disk that nothing counts.
            self.storage.remove(infohash)?;
            self.tracks.remove(infohash);
        }
        Ok(())
    }

    /// "Clear cache": drops everything except saved and protected songs.
    pub fn clear_cache(&mut self) -> Result<Vec<String>, CacheError> {
        self.remove_where(|t, protected| t.pool != Pool::Pinned && !protected)
    }

    /// "Clear everything", saved songs included.
    pub fn clear_all(&mut self) -> Result<(), CacheError> {
        self.remove_where(|_, _| true).map(drop)
    }

    // ---- internals ----

    fn bytes_where(&self, keep: impl Fn(&LocalTrack) -> bool) -> u64 {
        self.tracks.values().filter(|t| keep(t)).map(|t| t.size_bytes).sum()
    }

    /// Bytes that eviction could free from these pools now.
    fn freeable_bytes(&self, pools: &[Pool]) -> u64 {
        self.bytes_where(|t| {
            t.pool != Pool::Pinned
                && pools.contains(&t.pool)
                && !self.protected.contains(&t.infohash)
        })
    }

    /// Bytes that can never be evicted: pinned plus protected.
    fn untouchable_bytes(&self) -> u64 {
        self.bytes_where(|t| t.pool == Pool::Pinned || self.protected.contains(&t.infohash))
    }

    fn pin_track(&mut self, t: LocalTrack) -> Result<(), CacheError> {
        if t.pool == Pool::Pinned {
            return Ok(());
        }
        let extra = if self.protected.contains(&t.infohash) { 0 } else { t.size_bytes };
        if self.untouchable_bytes() + extra > self.cap {
            return Err(CacheError::PinnedExceedsCap);
        }
        self.save(LocalTrack { pool: Pool::Pinned, ..t })
    }

    fn enforce(&mut self) -> Result<Vec<String>, CacheError> {
        let over = self.usage_bytes().saturating_sub(self.cap);
        let mut evicted = self.evict(over, &[Pool::Hot, Pool::Donated])?;
        let over = self.pool_usage(Pool::Donated).saturating_sub(self.donated_cap);
        evicted.extend(self.evict(over, &[Pool::Donated])?);
        Ok(evicted)
    }

    fn evict(&mut self, bytes_needed: u64, pools: &[Pool]) -> Result<Vec<String>, CacheError> {
        if bytes_needed == 0 {
            return Ok(Vec::new());
        }
        let victims = choose_evictions(&EvictionRequest {
            tracks: &self.tracks.values().collect::<Vec<_>>(),
            protected: &self.protected,
            evictable_pools: pools,
            bytes_needed,
            policy: self.policy,
            now: (self.clock)(),
            config: self.score_config,
        });
        victims.iter().try_for_each(|h| self.remove(h))?;
        Ok(victims)
    }

    fn remove_where(
        &mut self,
        gone: impl Fn(&LocalTrack, bool) -> bool,
    ) -> Result<Vec<String>, CacheError> {
        let hashes: Vec<String> = self
            .tracks
            .values()
            .filter(|t| gone(t, self.protected.contains(&t.infohash)))
            .map(|t| t.infohash.clone())
            .collect();
        hashes.iter().try_for_each(|h| self.remove(h))?;
        Ok(hashes)
    }

    fn edit(
        &mut self,
        infohash: &str,
        change: impl FnOnce(&mut LocalTrack),
    ) -> Result<(), CacheError> {
        let mut t = self.tracks.get(infohash).cloned().ok_or(CacheError::NotFound)?;
        change(&mut t);
        self.save(t)
    }

    /// Persist first, then update memory, so a failed write cannot leave a row that is not on disk.
    fn save(&mut self, t: LocalTrack) -> Result<(), CacheError> {
        self.storage.save(&t)?;
        self.tracks.insert(t.infohash.clone(), t);
        Ok(())
    }
}
