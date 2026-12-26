//! The command line prints exactly what the TypeScript simulator prints. The files in `golden/` are the
//! output of `pnpm sim` with the same flags.

use std::process::Command;

fn check(golden: &str, flags: &str) {
    let out = Command::new(env!("CARGO_BIN_EXE_swarmplay-sim"))
        .args(flags.split(' '))
        .output()
        .expect("the simulator runs");
    let got = String::from_utf8(out.stdout).unwrap();
    for (got, want) in got.lines().zip(golden.lines()) {
        assert_eq!(got, want, "with {flags}");
    }
    assert_eq!(got, golden, "with {flags}");
}

#[test]
fn swarm_scenarios() {
    check(include_str!("golden/all20.md"), "--all --nodes 20 --seed 1");
    check(include_str!("golden/seed7.md"), "--all --nodes 12 --seed 7");
    let flac = "--all --nodes 100 --seed 1 --track-mb 30 --bitrate-kbps 900";
    check(include_str!("golden/flac.md"), flac);
}

#[test]
fn web_source_choice() {
    check(include_str!("golden/sources.md"), "--scenario flaky-mirrors --nodes 50 --seed 1");
}

#[test]
fn predictive_prefetch() {
    check(include_str!("golden/prefetch.md"), "--scenario predictive-prefetch --nodes 50 --seed 1");
}

#[test]
fn peer_locality() {
    check(include_str!("golden/locality.md"), "--scenario peer-locality --nodes 400 --seed 1");
}
