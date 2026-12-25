//! The local song cache: what to evict, and the only code that may write to it.

mod cache_manager;
mod cache_storage;
mod eviction;
mod scoring;

pub use cache_manager::{CacheError, CacheManager, CacheOptions, Clock, system_clock};
pub use cache_storage::{CacheStorage, MemoryCacheStorage, StorageError};
pub use eviction::{EvictionRequest, choose_evictions};
pub use scoring::{ScoreConfig, eviction_score};
