//! `swarmplay catalog validate`: hard rule 1 of `CLAUDE.md`. Every song has a license from the list, a
//! license link and a source. It reads raw JSON, so it can also explain what is wrong with a broken draft.

use std::collections::HashSet;

use serde_json::Value;
use swarmplay_core::{
    licenses::{SELF_SOURCE, is_allowed_license, is_http_url},
    loudness::{MAX_LOUDNESS_LUFS, MIN_LOUDNESS_LUFS},
    manifest::MAX_MIRRORS,
};

/// Every problem in a seed file, or the number of songs when there is none.
pub fn validate_seed(seed: &Value) -> Result<usize, Vec<String>> {
    let Some(tracks) = seed["tracks"].as_array() else {
        return Err(vec!["\"tracks\" must be a list".into()]);
    };
    let mut errors = Vec::new();
    let mut ids = HashSet::new();
    for t in tracks {
        let text = |k: &str| t[k].as_str().unwrap_or_default();
        let name = [text("slug"), text("title"), "a track"].into_iter().find(|s| !s.is_empty());
        let mut fail = |problem: String| {
            errors.push(format!("{}: {problem}", name.unwrap_or_default()));
        };
        if text("title").is_empty() || text("artist").is_empty() {
            fail("title/artist required".into());
        }
        if !ids.insert(t["id"].to_string()) {
            fail("duplicate id".into());
        }
        if !is_allowed_license(text("license")) {
            fail(format!("license \"{}\" not allowed", text("license")));
        }
        if !is_http_url(text("licenseUrl")) {
            fail("license_url must be an http(s) URL".into());
        }
        // Tones that this repository generates point at their script.
        let generated = text("origin") == "generated" && text("sourceUrl").starts_with("tools/");
        let source = text("sourceUrl");
        if !(generated || source == SELF_SOURCE || is_http_url(source)) {
            fail("source_url must be an http(s) URL".into());
        }
        if let Some(mirrors) = t.get("mirrors") {
            match mirrors.as_array().filter(|m| m.len() <= MAX_MIRRORS) {
                None => fail(format!("mirrors must be a list of at most {MAX_MIRRORS} links")),
                Some(list) => {
                    for m in list {
                        let url = m.as_str().unwrap_or_default();
                        // Phones refuse plain http.
                        if !url.starts_with("https://") || !is_http_url(url) {
                            let shown: String = url.chars().take(60).collect();
                            fail(format!("mirror \"{shown}\" must be an https URL"));
                        }
                    }
                }
            }
        }
        // The range devices accept. They would drop the song otherwise.
        if let Some(l) = t.get("loudnessLufs")
            && !l.as_f64().is_some_and(|l| (MIN_LOUDNESS_LUFS..=MAX_LOUDNESS_LUFS).contains(&l))
        {
            fail(format!(
                "loudnessLufs must be a number from {MIN_LOUDNESS_LUFS} to {MAX_LOUDNESS_LUFS}"
            ));
        }
    }
    if errors.is_empty() { Ok(tracks.len()) } else { Err(errors) }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn check(over: Value) -> Result<usize, String> {
        let mut t = json!({
            "id": "a", "title": "Tone A", "artist": "Test", "license": "CC0",
            "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
            "sourceUrl": "https://example.org/a",
        });
        for (k, v) in over.as_object().unwrap() {
            t[k] = v.clone();
        }
        validate_seed(&json!({ "tracks": [t] })).map_err(|e| e.join("\n"))
    }

    fn assert_fails(over: Value, with: &str) {
        let e = check(over).unwrap_err();
        assert!(e.contains(with), "{e}");
    }

    #[test]
    fn accepts_a_licensed_track_with_a_source() {
        assert_eq!(check(json!({ "loudnessLufs": -14.2 })), Ok(1));
        assert_eq!(check(json!({ "sourceUrl": SELF_SOURCE })), Ok(1));
        assert_eq!(check(json!({ "origin": "generated", "sourceUrl": "tools/x.mjs" })), Ok(1));
        assert_eq!(validate_seed(&json!({ "tracks": [] })), Ok(0));
    }

    #[test]
    fn rejects_a_missing_license_or_source() {
        assert_fails(json!({ "license": "All rights reserved" }), "not allowed");
        assert_fails(json!({ "sourceUrl": null }), "source_url");
        assert_fails(json!({ "sourceUrl": "tools/x.mjs" }), "source_url");
        assert_fails(json!({ "licenseUrl": "ftp://x" }), "license_url");
        assert_fails(json!({ "artist": "" }), "title/artist");
        assert!(validate_seed(&json!({})).is_err());
    }

    #[test]
    fn rejects_loudness_and_mirrors_that_devices_would_refuse() {
        for bad in [json!(12), json!(-71), json!("loud"), json!(null)] {
            assert_fails(
                json!({ "loudnessLufs": bad }),
                "loudnessLufs must be a number from -70 to 0",
            );
        }
        assert_fails(json!({ "mirrors": ["http://example.org/a.mp3"] }), "must be an https URL");
        assert_fails(json!({ "mirrors": vec!["https://x.example/a"; 9] }), "at most 8");
    }

    #[test]
    fn finds_duplicate_ids() {
        let t = json!({ "id": "a", "title": "T" });
        let e = validate_seed(&json!({ "tracks": [t, t] })).unwrap_err();
        assert!(e.iter().any(|e| e == "T: duplicate id"));
    }
}
