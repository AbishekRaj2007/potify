//! Locality-aware peers: which WebRTC peers to let go of while downloading a song, so that close, direct
//! peers do the work.
//! - A peer on the same network is the cheapest and fastest path there is.
//! - A peer behind the TURN relay costs the relay's capped budget and adds latency.
//! - A connection slot held by a far, slow peer is one a closer peer in the queue cannot use.
//!
//! The caller reads candidate types and round-trip times from WebRTC stats, never addresses.

use std::{
    cmp::Ordering,
    collections::{BTreeMap, HashSet},
};

use serde::{Deserialize, Serialize};

/// How a peer is connected, best first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PeerPath {
    Lan,
    Direct,
    Unknown,
    Relay,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PeerLink {
    pub id: String,
    pub path: PeerPath,
    /// Round-trip time, or `None` if WebRTC has not measured it yet.
    pub rtt_ms: Option<f64>,
    /// Bytes per second this peer sends us now.
    pub download_bps: f64,
    /// Bytes this peer has sent on this connection.
    pub downloaded_bytes: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LocalityOptions {
    /// Drop relayed peers only while this many direct or LAN peers have sent data. 4 and not 2: in the
    /// simulator, a small swarm that let its relay go stalled more often when a direct peer then left.
    pub min_useful: usize,
    /// Peers kept per song. Beyond this the worst-connected go, so queued peers get a slot.
    pub max_peers: usize,
    /// The fastest peers are never dropped, whatever their path: playback needs the bytes.
    pub keep_fastest: usize,
    /// Bytes per second the direct and LAN peers must deliver together before a relayed peer may go.
    /// 0 means no rate condition.
    pub needed_bps: f64,
}

impl Default for LocalityOptions {
    fn default() -> Self {
        Self { min_useful: 4, max_peers: 8, keep_fastest: 2, needed_bps: 0.0 }
    }
}

/// The rate close peers must reach before relays go: twice what playback consumes.
pub fn playback_safe_bps(size_bytes: f64, duration_s: f64) -> f64 {
    if size_bytes > 0.0 && duration_s > 0.0 { 2.0 * size_bytes / duration_s } else { 0.0 }
}

/// The path of a connection from its ICE candidate types.
pub fn path_from_candidates(local: Option<&str>, remote: Option<&str>) -> PeerPath {
    let known = |c: Option<&str>| matches!(c, Some("host" | "srflx" | "prflx"));
    match (local, remote) {
        (Some("relay"), _) | (_, Some("relay")) => PeerPath::Relay,
        (Some("host"), Some("host")) => PeerPath::Lan,
        (l, r) if known(l) && known(r) => PeerPath::Direct,
        _ => PeerPath::Unknown,
    }
}

/// Best-connected first: path, then round-trip time, then speed, then id.
pub fn compare_links(a: &PeerLink, b: &PeerLink) -> Ordering {
    let rtt = |l: &PeerLink| l.rtt_ms.unwrap_or(f64::INFINITY);
    a.path
        .cmp(&b.path)
        .then(rtt(a).total_cmp(&rtt(b)))
        .then(b.download_bps.total_cmp(&a.download_bps))
        .then_with(|| a.id.cmp(&b.id))
}

/// The peers to disconnect now. Never a LAN peer and never one of the fastest. Relayed peers go once enough
/// close peers deliver fast enough together; then, above `max_peers`, the worst-connected go.
pub fn peers_to_drop(links: &[PeerLink], opts: &LocalityOptions) -> Vec<String> {
    let mut by_speed: Vec<&PeerLink> = links.iter().filter(|l| l.download_bps > 0.0).collect();
    by_speed.sort_by(|a, b| {
        b.download_bps.total_cmp(&a.download_bps).then_with(|| compare_links(a, b))
    });
    let fastest: HashSet<&str> =
        by_speed.iter().take(opts.keep_fastest).map(|l| l.id.as_str()).collect();
    let protected = |l: &PeerLink| l.path == PeerPath::Lan || fastest.contains(l.id.as_str());

    let close = || links.iter().filter(|l| matches!(l.path, PeerPath::Lan | PeerPath::Direct));
    let useful = close().filter(|l| l.downloaded_bytes > 0.0).count();
    let close_bps: f64 = close().map(|l| l.download_bps).sum();

    let mut drop: HashSet<&str> = HashSet::new();
    if useful >= opts.min_useful && close_bps >= opts.needed_bps {
        let relayed = links.iter().filter(|l| l.path == PeerPath::Relay && !protected(l));
        drop.extend(relayed.map(|l| l.id.as_str()));
    }
    let mut kept: Vec<&PeerLink> = links.iter().filter(|l| !drop.contains(l.id.as_str())).collect();
    let excess = kept.len().saturating_sub(opts.max_peers);
    kept.retain(|l| !protected(l));
    kept.sort_by(|a, b| compare_links(b, a)); // worst first
    drop.extend(kept.iter().take(excess).map(|l| l.id.as_str()));
    links.iter().filter(|l| drop.contains(l.id.as_str())).map(|l| l.id.clone()).collect()
}

/// Bytes received from other listeners, by connection path.
pub type BytesByPath = BTreeMap<PeerPath, u64>;

/// Add the non-zero counts of `add` into `into`.
pub fn add_bytes_by_path(into: &mut BytesByPath, add: &BytesByPath) {
    for (path, n) in add.iter().filter(|(_, n)| **n > 0) {
        *into.entry(*path).or_default() += n;
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PathShare {
    pub path: PeerPath,
    pub bytes: u64,
    /// Share of all peer bytes, 0 to 100.
    pub pct: f64,
}

/// How the bytes from other listeners reached this device. Each row is one play: its peer bytes and, when
/// measured, their split. Bytes without a path count as unknown, so the shares add up to the play log.
pub fn summarize_peer_paths<'a>(
    rows: impl IntoIterator<Item = (u64, Option<&'a BytesByPath>)>,
) -> Vec<PathShare> {
    let mut sum = BytesByPath::new();
    for (peers, paths) in rows {
        let mut credited = 0;
        for path in [PeerPath::Lan, PeerPath::Direct, PeerPath::Relay] {
            let n = paths.and_then(|p| p.get(&path)).copied().unwrap_or(0);
            *sum.entry(path).or_default() += n;
            credited += n;
        }
        *sum.entry(PeerPath::Unknown).or_default() += peers.saturating_sub(credited);
    }
    let total: u64 = sum.values().sum();
    let mut out: Vec<PathShare> = sum
        .into_iter()
        .filter(|(_, bytes)| *bytes > 0)
        .map(|(path, bytes)| PathShare { path, bytes, pct: bytes as f64 / total as f64 * 100.0 })
        .collect();
    out.sort_by_key(|s| std::cmp::Reverse(s.bytes));
    out
}

#[cfg(test)]
mod tests {
    use proptest::prelude::*;

    use super::*;

    fn link(id: &str) -> PeerLink {
        PeerLink {
            id: id.into(),
            path: PeerPath::Direct,
            rtt_ms: Some(40.0),
            download_bps: 0.0,
            downloaded_bytes: 0.0,
        }
    }

    fn sending(id: &str, path: PeerPath, bps: f64) -> PeerLink {
        PeerLink { path, download_bps: bps, downloaded_bytes: 1000.0, ..link(id) }
    }

    fn drop(links: &[PeerLink]) -> Vec<String> {
        peers_to_drop(links, &LocalityOptions::default())
    }

    #[test]
    fn names_the_path_from_the_ice_candidate_types() {
        for (l, r, want) in [
            (Some("host"), Some("host"), PeerPath::Lan),
            (Some("srflx"), Some("host"), PeerPath::Direct),
            (Some("prflx"), Some("srflx"), PeerPath::Direct),
            (Some("relay"), Some("host"), PeerPath::Relay),
            (Some("host"), Some("relay"), PeerPath::Relay),
            (None, Some("host"), PeerPath::Unknown),
            (Some("weird"), Some("host"), PeerPath::Unknown),
        ] {
            assert_eq!(path_from_candidates(l, r), want);
        }
    }

    #[test]
    fn orders_by_path_then_round_trip_time() {
        let mut v = [
            PeerLink { path: PeerPath::Relay, rtt_ms: Some(5.0), ..link("relay") },
            PeerLink { rtt_ms: Some(300.0), ..link("far") },
            PeerLink { rtt_ms: None, ..link("unmeasured") },
            PeerLink { rtt_ms: Some(20.0), ..link("near") },
            PeerLink { path: PeerPath::Lan, rtt_ms: Some(90.0), ..link("lan") },
            PeerLink { path: PeerPath::Unknown, ..link("mystery") },
        ];
        v.sort_by(compare_links);
        let ids: Vec<_> = v.iter().map(|l| l.id.as_str()).collect();
        assert_eq!(ids, ["lan", "near", "far", "unmeasured", "mystery", "relay"]);
    }

    #[test]
    fn lets_relayed_peers_go_once_four_direct_peers_deliver() {
        let mut links: Vec<_> =
            ["a", "b", "c", "d"].iter().map(|id| sending(id, PeerPath::Direct, 500.0)).collect();
        links.push(sending("r", PeerPath::Relay, 100.0));
        assert_eq!(drop(&links), ["r"]);
        assert!(drop(&links[1..]).is_empty(), "a small swarm keeps its relay");
    }

    #[test]
    fn keeps_relayed_peers_until_the_close_peers_alone_can_feed_playback() {
        let links = [
            sending("a", PeerPath::Direct, 30_000.0),
            sending("b", PeerPath::Direct, 30_000.0),
            sending("r", PeerPath::Relay, 20_000.0),
        ];
        let with = |needed_bps| {
            let o = LocalityOptions {
                keep_fastest: 0,
                min_useful: 2,
                needed_bps,
                ..Default::default()
            };
            peers_to_drop(&links, &o)
        };
        assert!(with(80_000.0).is_empty());
        assert_eq!(with(60_000.0), ["r"]);
        assert_eq!(playback_safe_bps(4e6, 200.0), 40_000.0);
        assert_eq!(playback_safe_bps(4e6, 0.0), 0.0);
    }

    #[test]
    fn never_drops_a_fast_relayed_peer_or_a_lan_peer() {
        let links = [
            sending("a", PeerPath::Direct, 10.0),
            sending("b", PeerPath::Direct, 10.0),
            sending("r", PeerPath::Relay, 9000.0),
        ];
        let o = LocalityOptions { min_useful: 2, ..Default::default() };
        assert!(peers_to_drop(&links, &o).is_empty());
        let lan: Vec<_> =
            (0..12).map(|i| PeerLink { path: PeerPath::Lan, ..link(&format!("l{i}")) }).collect();
        assert!(drop(&lan).is_empty());
    }

    #[test]
    fn above_the_cap_the_worst_connected_make_room() {
        let links: Vec<_> = (0..10)
            .map(|i| PeerLink { rtt_ms: Some(10.0 * f64::from(i + 1)), ..link(&format!("p{i}")) })
            .collect();
        assert_eq!(drop(&links), ["p8", "p9"]);
    }

    fn links(max: usize) -> impl Strategy<Value = Vec<PeerLink>> {
        let path = prop_oneof![
            Just(PeerPath::Lan),
            Just(PeerPath::Direct),
            Just(PeerPath::Relay),
            Just(PeerPath::Unknown)
        ];
        let one = (path, prop::option::of(1..1000u32), 0..100_000u32, 0..10_000u32);
        prop::collection::vec(one, 0..=max).prop_map(|v| {
            let link = |(i, (path, rtt, bps, got))| PeerLink {
                id: format!("p{i}"),
                path,
                rtt_ms: Option::map(rtt, f64::from),
                download_bps: f64::from(bps),
                downloaded_bytes: f64::from(got),
            };
            v.into_iter().enumerate().map(link).collect()
        })
    }

    proptest! {
        #[test]
        fn never_drops_lan_or_the_fastest_and_respects_the_cap(links in links(30)) {
            let o = LocalityOptions::default();
            let dropped = drop(&links);
            let mut fast: Vec<_> = links.iter().filter(|l| l.download_bps > 0.0).collect();
            fast.sort_by(|a, b| b.download_bps.total_cmp(&a.download_bps).then_with(|| compare_links(a, b)));
            fast.truncate(o.keep_fastest);
            let guarded = |l: &&PeerLink| l.path == PeerPath::Lan || fast.iter().any(|f| f.id == l.id);
            prop_assert!(links.iter().filter(guarded).all(|l| !dropped.contains(&l.id)));
            let left = links.len() - dropped.len();
            prop_assert!(left <= o.max_peers.max(links.iter().filter(guarded).count()));
        }

        #[test]
        fn under_the_cap_only_relays_go_and_only_when_close_peers_feed_playback(
            links in links(8), needed in 0..300_000u32,
        ) {
            let o = LocalityOptions { needed_bps: f64::from(needed), ..Default::default() };
            let close: Vec<_> =
                links.iter().filter(|l| matches!(l.path, PeerPath::Lan | PeerPath::Direct)).collect();
            for id in peers_to_drop(&links, &o) {
                prop_assert_eq!(links.iter().find(|l| l.id == id).unwrap().path, PeerPath::Relay);
                prop_assert!(close.iter().map(|l| l.download_bps).sum::<f64>() >= o.needed_bps);
                prop_assert!(close.iter().filter(|l| l.downloaded_bytes > 0.0).count() >= o.min_useful);
            }
        }
    }

    #[test]
    fn splits_peer_bytes_by_path_and_keeps_the_rest_as_unknown() {
        let measured = BytesByPath::from([(PeerPath::Lan, 600), (PeerPath::Relay, 100)]);
        let shares = summarize_peer_paths([(1000, Some(&measured)), (500, None)]);
        let got: Vec<_> = shares.iter().map(|s| (s.path, s.bytes)).collect();
        assert_eq!(got, [(PeerPath::Unknown, 800), (PeerPath::Lan, 600), (PeerPath::Relay, 100)]);
        assert!((shares.iter().map(|s| s.pct).sum::<f64>() - 100.0).abs() < 1e-9);
        assert!(summarize_peer_paths([(0, None)]).is_empty());
    }

    #[test]
    fn adds_counts_by_path() {
        let mut a = BytesByPath::from([(PeerPath::Lan, 1)]);
        let b =
            BytesByPath::from([(PeerPath::Lan, 2), (PeerPath::Relay, 0), (PeerPath::Direct, 3)]);
        add_bytes_by_path(&mut a, &b);
        assert_eq!(a, BytesByPath::from([(PeerPath::Lan, 3), (PeerPath::Direct, 3)]));
    }
}
