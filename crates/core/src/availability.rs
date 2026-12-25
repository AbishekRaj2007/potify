//! The availability badge of a song. It counts only real replicas.

use std::collections::{HashMap, HashSet};

/// Below this many online devices no peer count is shown: "0 peers" on a tiny network is noise.
pub const MIN_NETWORK_FOR_PEER_COUNT: usize = 5;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Availability {
    Available {
        peers: usize,
        show_count: bool,
    },
    /// No live replica, but a seeder or web seed has it.
    BackedUp,
    /// Nobody can serve it now. The listener can request it.
    OwnerOffline,
}

impl Availability {
    pub fn of(replicas: usize, backed_up: bool, network_size: usize) -> Self {
        if replicas > 0 {
            let show_count = network_size >= MIN_NETWORK_FOR_PEER_COUNT;
            Self::Available { peers: replicas, show_count }
        } else if backed_up {
            Self::BackedUp
        } else {
            Self::OwnerOffline
        }
    }

    pub fn label(self) -> String {
        match self {
            Self::Available { peers: 1, show_count: true } => "Available (1 peer)".into(),
            Self::Available { peers, show_count: true } => format!("Available ({peers} peers)"),
            Self::Available { .. } => "Available".into(),
            Self::BackedUp => "Backed up".into(),
            Self::OwnerOffline => "Owner offline, request".into(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrackRequest {
    pub track_id: String,
    pub infohash: String,
    pub requester_id: String,
    pub fulfilled: bool,
}

/// Open requests whose song now has a live holder or a backup.
pub fn fulfillable_requests<'a>(
    requests: &'a [TrackRequest],
    counts: &HashMap<&str, usize>,
    backed_up: &HashSet<&str>,
) -> Vec<&'a TrackRequest> {
    let can_be_served = |r: &&TrackRequest| {
        let h = r.infohash.as_str();
        !r.fulfilled && (counts.get(h).is_some_and(|n| *n > 0) || backed_up.contains(h))
    };
    requests.iter().filter(can_be_served).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shows_peers_only_when_the_network_is_big_enough() {
        assert_eq!(Availability::of(3, true, 20).label(), "Available (3 peers)");
        assert_eq!(Availability::of(1, false, 20).label(), "Available (1 peer)");
        assert_eq!(Availability::of(1, true, 2).label(), "Available");
        assert_eq!(Availability::of(0, true, 20), Availability::BackedUp);
        assert_eq!(Availability::of(0, false, 20), Availability::OwnerOffline);
    }

    #[test]
    fn finds_requests_that_can_now_be_satisfied() {
        let request = |id: &str, fulfilled| TrackRequest {
            track_id: id.into(),
            infohash: id.into(),
            requester_id: "u".into(),
            fulfilled,
        };
        let all =
            [request("a", false), request("b", false), request("c", true), request("d", false)];
        let got =
            fulfillable_requests(&all, &HashMap::from([("a", 1), ("c", 5)]), &HashSet::from(["d"]));
        assert_eq!(got.iter().map(|r| r.track_id.as_str()).collect::<Vec<_>>(), ["a", "d"]);
    }
}
