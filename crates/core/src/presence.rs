//! What a device can do for the network right now, and what counts as a replica.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::types::{OFFLINE_AFTER_MS, PresenceState};

/// Sampled from the platform: visibility, audio events, settings and connection.
#[derive(Debug, Clone, Copy)]
pub struct PresenceInputs {
    pub online: bool,
    pub tab_visible: bool,
    pub audio_playing: bool,
    /// The "Help the network" setting.
    pub seeding_enabled: bool,
    pub save_data: bool,
    pub under_bandwidth_cap: bool,
}

impl PresenceInputs {
    /// Serve other peers only when all of it holds (`plan.md` section 6).
    pub fn can_serve(&self) -> bool {
        self.online
            && self.seeding_enabled
            && !self.save_data
            && self.under_bandwidth_cap
            && (self.tab_visible || self.audio_playing)
    }

    pub fn state(&self) -> PresenceState {
        if !self.online {
            PresenceState::Offline
        } else if self.audio_playing {
            PresenceState::Playing
        } else if self.can_serve() {
            PresenceState::Seeding
        } else {
            PresenceState::Idle
        }
    }
}

/// What a device publishes about itself. No personal data beyond the anonymous user id.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresencePayload {
    /// Random per-tab id: a user can have several devices.
    pub device_id: String,
    pub user_id: Option<String>,
    pub state: PresenceState,
    pub can_serve: bool,
    /// Infohashes of the complete songs held here.
    pub holds: Vec<String>,
    /// Free bytes in the donated pool.
    pub free_donated_bytes: u64,
    /// 24-bit mask of the UTC hours in which this device is usually online.
    pub online_hours_mask: u32,
    pub heartbeat_at: i64,
}

impl PresencePayload {
    /// The state others see. A stale heartbeat means offline, whatever it last said.
    pub fn effective_state(&self, now: i64) -> PresenceState {
        if now - self.heartbeat_at < OFFLINE_AFTER_MS { self.state } else { PresenceState::Offline }
    }

    /// A replica is seeding or playing with a fresh heartbeat and may really serve. An installed app alone
    /// is not one (`CLAUDE.md`).
    pub fn is_replica(&self, now: i64) -> bool {
        self.can_serve
            && matches!(self.effective_state(now), PresenceState::Seeding | PresenceState::Playing)
    }
}

/// How many live replicas hold each infohash. Two devices of one account count twice.
pub fn replica_counts<'a>(
    entries: impl IntoIterator<Item = &'a PresencePayload>,
    now: i64,
) -> HashMap<&'a str, usize> {
    let mut counts = HashMap::new();
    for e in entries.into_iter().filter(|e| e.is_replica(now)) {
        for h in e.holds.iter().map(String::as_str).collect::<HashSet<_>>() {
            *counts.entry(h).or_default() += 1;
        }
    }
    counts
}

/// How many devices are online at all.
pub fn network_size(entries: &[PresencePayload], now: i64) -> usize {
    entries.iter().filter(|e| e.effective_state(now) != PresenceState::Offline).count()
}

#[cfg(test)]
mod tests {
    use super::*;

    const BASE: PresenceInputs = PresenceInputs {
        online: true,
        tab_visible: true,
        audio_playing: false,
        seeding_enabled: true,
        save_data: false,
        under_bandwidth_cap: true,
    };
    const NOW: i64 = 5_000_000;

    fn device(id: &str, i: PresenceInputs, holds: &[&str]) -> PresencePayload {
        PresencePayload {
            device_id: id.into(),
            user_id: Some("u".into()),
            state: i.state(),
            can_serve: i.can_serve(),
            holds: holds.iter().map(|s| s.to_string()).collect(),
            free_donated_bytes: 0,
            online_hours_mask: 0,
            heartbeat_at: NOW,
        }
    }

    #[test]
    fn maps_inputs_to_states() {
        use PresenceState::*;
        assert_eq!(BASE.state(), Seeding);
        assert_eq!(PresenceInputs { online: false, ..BASE }.state(), Offline);
        assert_eq!(PresenceInputs { audio_playing: true, ..BASE }.state(), Playing);
        for idle in [
            PresenceInputs { tab_visible: false, ..BASE },
            PresenceInputs { seeding_enabled: false, ..BASE },
            PresenceInputs { save_data: true, ..BASE },
            PresenceInputs { under_bandwidth_cap: false, ..BASE },
        ] {
            assert_eq!(idle.state(), Idle);
        }
    }

    #[test]
    fn a_hidden_tab_that_plays_audio_may_still_serve() {
        assert!(PresenceInputs { tab_visible: false, audio_playing: true, ..BASE }.can_serve());
    }

    #[test]
    fn a_replica_needs_a_fresh_heartbeat_and_permission_to_serve() {
        let p = device("d", BASE, &["h"]);
        assert!(p.is_replica(NOW + 89_000) && !p.is_replica(NOW + 90_000));
        let hidden = PresenceInputs { tab_visible: false, ..BASE };
        assert!(!device("d", hidden, &["h"]).is_replica(NOW));
        let selfish = PresenceInputs { audio_playing: true, seeding_enabled: false, ..BASE };
        assert!(!device("d", selfish, &["h"]).is_replica(NOW));
    }

    #[test]
    fn counts_replicas_per_song() {
        let entries = [
            device("d1", BASE, &["a", "b", "a"]),
            device("d2", PresenceInputs { audio_playing: true, ..BASE }, &["a"]),
            device("d3", PresenceInputs { tab_visible: false, ..BASE }, &["a"]),
        ];
        let c = replica_counts(&entries, NOW);
        assert_eq!((c["a"], c["b"]), (2, 1));
        assert_eq!(network_size(&entries, NOW), 3);
    }
}
