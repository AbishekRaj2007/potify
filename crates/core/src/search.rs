use std::cmp::Reverse;

use crate::{js, types::CatalogTrack};

/// Local search over the on-device catalog. Every word must appear in the title, artist, album or license.
/// Title matches rank above the others, and matches at the start of the title above those inside it.
pub fn search_tracks<'a>(tracks: &'a [CatalogTrack], query: &str) -> Vec<&'a CatalogTrack> {
    let query = query.to_lowercase();
    let words: Vec<&str> = query.split(js::is_space).filter(|w| !w.is_empty()).take(8).collect();
    if words.is_empty() {
        return tracks.iter().collect();
    }
    let mut scored: Vec<(u32, &CatalogTrack)> = tracks
        .iter()
        .filter_map(|t| {
            let title = t.title.to_lowercase();
            let album = t.album.as_deref().unwrap_or_default();
            let hay = format!("{title} {} {album} {}", t.artist, t.license).to_lowercase();
            let score = words.iter().map(|w| {
                if title.starts_with(w) {
                    3
                } else if title.contains(w) {
                    2
                } else {
                    1
                }
            });
            words.iter().all(|w| hay.contains(w)).then(|| (score.sum(), t))
        })
        .collect();
    scored.sort_by(|(sa, a), (sb, b)| {
        Reverse(sa).cmp(&Reverse(sb)).then_with(|| js::locale_cmp(&a.title, &b.title))
    });
    scored.into_iter().map(|(_, t)| t).collect()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn track(title: &str, artist: &str, album: Option<&str>) -> CatalogTrack {
        serde_json::from_value(json!({
            "id": title, "title": title, "artist": artist, "album": album, "durationS": 1,
            "infohash": "a", "sha256": "b", "sizeBytes": 1, "format": "aac", "bitrateKbps": 128,
            "license": "CC0", "status": "active",
        }))
        .unwrap()
    }

    #[test]
    fn requires_every_word_and_ranks_title_prefixes_first() {
        let lib = [
            track("Slow Orbit", "Lyra", None),
            track("Orbit Lights", "Nova", Some("Night")),
            track("Quiet Harbor", "Orbital Band", None),
            track("Glass", "Lyra", None),
        ];
        let search = |q| -> Vec<&str> {
            search_tracks(&lib, q).into_iter().map(|t| t.title.as_str()).collect()
        };
        assert_eq!(search("  ").len(), 4);
        assert_eq!(search("ORBIT"), ["Orbit Lights", "Slow Orbit", "Quiet Harbor"]);
        assert_eq!(search("lyra glass"), ["Glass"]);
        assert_eq!(search("night"), ["Orbit Lights"]);
        assert_eq!(search("cc0 lyra"), ["Glass", "Slow Orbit"]);
        assert!(search("nothing here").is_empty());
    }
}
