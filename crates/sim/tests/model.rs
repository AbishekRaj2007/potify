//! What the swarm model must show, whatever the exact numbers are.

use swarmplay_sim::{
    model::{SimConfig, SimResult, run_sim},
    scenarios::{Scenario, ScenarioOptions, build_scenario},
};

fn config(s: Scenario, nodes: usize, hours: usize) -> SimConfig {
    build_scenario(
        s,
        ScenarioOptions { nodes, seed: 42, hours, track_mb: None, bitrate_kbps: None },
    )
}

fn run(s: Scenario, nodes: usize, hours: usize) -> SimResult {
    run_sim(config(s, nodes, hours))
}

#[test]
fn is_deterministic_for_a_seed() {
    assert_eq!(run(Scenario::GrowingSwarm, 20, 24), run(Scenario::GrowingSwarm, 20, 24));
}

#[test]
fn one_user_is_served_by_the_web_seed_alone() {
    let r = run(Scenario::ColdStart, 1, 4);
    assert_eq!((r.failed_plays, r.peer_bytes, r.availability_pct), (0, 0.0, 100.0));
    assert!(r.webseed_bytes > 0.0);
}

#[test]
fn peers_take_over_as_the_swarm_grows() {
    let offload = |n| run(Scenario::GrowingSwarm, n, 24).peer_offload_pct.unwrap_or(0.0);
    assert!(offload(20) > offload(3) && offload(20) > 20.0);
}

#[test]
fn songs_with_enough_replicas_survive_the_uploader_and_the_controller_matters() {
    let with = run(Scenario::UploaderLeaves, 30, 48);
    assert!(with.controller_assignments > 0);
    assert!(with.availability_target_met_pct.unwrap() >= 99.0);
    let without = SimConfig { controller: false, ..config(Scenario::UploaderLeaves, 30, 48) };
    assert!(with.availability_pct > run_sim(without).availability_pct);
}

#[test]
fn the_cache_never_exceeds_its_cap_under_pressure() {
    let r = run(Scenario::CachePressure, 10, 12);
    assert!(r.max_cache_usage_ratio <= 1.0 && r.plays > 100);
}

#[test]
fn a_popular_burst_is_served_by_peers() {
    let r = run(Scenario::PopularBurst, 20, 6);
    assert!(r.peer_offload_pct.unwrap() > 10.0 && r.failed_plays == 0);
}
