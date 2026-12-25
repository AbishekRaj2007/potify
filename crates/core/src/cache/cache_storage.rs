use std::{
    collections::BTreeMap,
    sync::{Arc, Mutex},
};

use thiserror::Error;

use crate::types::LocalTrack;

#[derive(Debug, Clone, PartialEq, Eq, Error)]
#[error("Cache storage failed: {0}")]
pub struct StorageError(pub String);

/// Storage edge of the cache. `remove` must delete both the index row and the bytes, because eviction works
/// on whole tracks.
pub trait CacheStorage {
    fn load_index(&self) -> Result<Vec<LocalTrack>, StorageError>;
    fn save(&mut self, track: &LocalTrack) -> Result<(), StorageError>;
    fn remove(&mut self, infohash: &str) -> Result<(), StorageError>;
}

/// In-memory storage for tests and the simulator. Clones share the same rows, so a test can "reload".
#[derive(Debug, Clone, Default)]
pub struct MemoryCacheStorage {
    rows: Arc<Mutex<BTreeMap<String, LocalTrack>>>,
}

impl MemoryCacheStorage {
    fn rows(&self) -> std::sync::MutexGuard<'_, BTreeMap<String, LocalTrack>> {
        self.rows.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

impl CacheStorage for MemoryCacheStorage {
    fn load_index(&self) -> Result<Vec<LocalTrack>, StorageError> {
        Ok(self.rows().values().cloned().collect())
    }

    fn save(&mut self, track: &LocalTrack) -> Result<(), StorageError> {
        self.rows().insert(track.infohash.clone(), track.clone());
        Ok(())
    }

    fn remove(&mut self, infohash: &str) -> Result<(), StorageError> {
        self.rows().remove(infohash);
        Ok(())
    }
}
