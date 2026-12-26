//! Framework-free Swarmplay logic, ported from `packages/core` (see `docs/rust-port.md`).
//! Nothing here knows about a UI. Module names match the TypeScript files.

pub mod audio_format;
pub mod availability;
pub mod cache;
pub mod crossfade;
pub mod duplicates;
pub mod error;
pub mod fetch;
pub mod gapless;
pub mod gateway;
pub mod hash;
pub mod http;
pub mod js;
pub mod licenses;
pub mod lobby;
pub mod loudness;
pub mod manifest;
pub mod metrics;
pub mod peer_locality;
pub mod play_counter;
pub mod predict;
pub mod presence;
pub mod public_swarm;
pub mod queue;
pub mod recommend;
pub mod replica;
pub mod s3;
pub mod scrape;
pub mod search;
pub mod settings;
pub mod sleep_timer;
pub mod tags;
pub mod types;
