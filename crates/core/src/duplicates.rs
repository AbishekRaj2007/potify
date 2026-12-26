use std::collections::{HashMap, HashSet};

use crate::types::CatalogTrack;

/// One song as listed by one sharer (a channel's public key).
#[derive(Debug, Clone)]
pub struct Listing<'a> {
    pub track: &'a CatalogTrack,
    pub sharer: &'a str,
}

/// One row per song, with how many different people share it.
#[derive(Debug, Clone, PartialEq)]
pub struct SharedTrack<'a> {
    pub track: &'a CatalogTrack,
    pub sharers: usize,
}

/// Collapse the same song listed by several sharers into one row.
///
/// "Same song" means the same infohash. Two listings that claim the same SHA-256 under different infohashes
/// are not merged: nothing proves which swarm is the real one, and hiding one could hide the only working
/// copy. The input order is the priority order, so the first listing supplies the row. Blocked files never
/// get through.
pub fn collapse_listings<'a>(
    listings: impl IntoIterator<Item = Listing<'a>>,
    blocked: &HashSet<String>,
) -> Vec<SharedTrack<'a>> {
    let mut order: Vec<&CatalogTrack> = Vec::new();
    let mut who: HashMap<&str, HashSet<&str>> = HashMap::new();
    for l in listings.into_iter().filter(|l| !blocked.contains(&l.track.sha256)) {
        let sharers = who.entry(&l.track.infohash).or_insert_with(|| {
            order.push(l.track);
            HashSet::new()
        });
        sharers.insert(l.sharer);
    }
    order
        .into_iter()
        .map(|track| SharedTrack { track, sharers: who[track.infohash.as_str()].len() })
        .collect()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn song(infohash: &str, sha256: &str, title: &str) -> CatalogTrack {
        serde_json::from_value(json!({
            "id": infohash, "title": title, "artist": "A", "durationS": 1, "infohash": infohash,
            "sha256": sha256, "sizeBytes": 1, "format": "aac", "bitrateKbps": 128,
            "license": "CC0", "status": "active",
        }))
        .unwrap()
    }

    fn collapse(rows: &[(CatalogTrack, &str)], blocked: &[&str]) -> Vec<(String, usize)> {
        let listings = rows.iter().map(|(track, sharer)| Listing { track, sharer });
        let blocked = blocked.iter().map(|s| s.to_string()).collect();
        let out = collapse_listings(listings, &blocked);
        out.into_iter().map(|s| (s.track.title.clone(), s.sharers)).collect()
    }

    #[test]
    fn shows_one_row_per_song_and_counts_each_sharer_once() {
        let rows = [
            (song("1", "A", "first"), "alice"),
            (song("2", "B", "other"), "alice"),
            (song("1", "A", "second"), "bob"),
            (song("1", "A", "third"), "bob"),
        ];
        assert_eq!(collapse(&rows, &[]), [("first".into(), 2), ("other".into(), 1)]);
    }

    #[test]
    fn never_lets_a_blocked_file_through() {
        assert!(collapse(&[(song("1", "A", "x"), "alice")], &["A"]).is_empty());
    }

    #[test]
    fn does_not_merge_the_same_file_under_different_infohashes() {
        let rows = [(song("1", "A", "real"), "alice"), (song("2", "A", "odd"), "mallory")];
        assert_eq!(collapse(&rows, &[]).len(), 2);
    }
}
