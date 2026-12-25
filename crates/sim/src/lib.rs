//! Swarm simulator, ported from `packages/sim`. Every run is reproducible from its seed and prints the same
//! tables as the TypeScript version.

pub mod locality_sim;
pub mod model;
pub mod prefetch_sim;
pub mod report;
pub mod rng;
pub mod scenarios;
pub mod source_sim;
