//! Manifest signing and verification: the TypeScript test cases, plus fixtures the TypeScript code signed.

use serde_json::{Value, json};
use swarmplay_core::{
    licenses::SELF_SOURCE,
    manifest::{
        ChannelKeys, MAX_MIRRORS, ManifestErrorCode, SignedManifest, VerifiedManifest,
        b64url_decode, b64url_encode, canonical_json, generate_channel_keys, sign_manifest,
        verify_manifest, web_seed_urls,
    },
};

fn track(n: u32, over: Value) -> Value {
    let mut t = json!({
        "title": format!("Song {n}"), "artist": "Artist", "durationS": 120,
        "infohash": format!("{n:040x}"), "sha256": format!("{n:064x}"), "sizeBytes": 1_000_000,
        "format": "aac", "bitrateKbps": 128, "license": "CC-BY-4.0",
        "licenseUrl": "https://creativecommons.org/licenses/by/4.0/",
        "sourceUrl": "https://example.org/song",
    });
    for (k, v) in over.as_object().unwrap() {
        t[k] = v.clone();
    }
    t
}

fn plain(n: u32) -> Value {
    track(n, json!({}))
}

fn keys() -> ChannelKeys {
    generate_channel_keys().unwrap()
}

fn manifest(key: &str, tracks: Vec<Value>, blocked: Vec<String>) -> Value {
    json!({ "v": 1, "channel": { "name": "Test", "publicKey": key }, "seq": 1,
        "updatedAt": "2026-01-01T00:00:00Z", "tracks": tracks, "blocked": blocked })
}

fn as_json(s: &SignedManifest) -> Value {
    serde_json::to_value(s).unwrap()
}

/// Sign these tracks with a new key and verify them again.
fn round_trip(tracks: Vec<Value>, blocked: Vec<String>) -> VerifiedManifest {
    let k = keys();
    let signed = sign_manifest(&manifest(&k.public_key, tracks, blocked), &k.private_key).unwrap();
    verify_manifest(&as_json(&signed), &k.public_key).unwrap()
}

fn titles(v: &VerifiedManifest) -> Vec<&str> {
    v.tracks.iter().map(|t| t.title.as_str()).collect()
}

fn code(input: &Value, key: &str) -> ManifestErrorCode {
    verify_manifest(input, key).unwrap_err().code
}

// ---- compatibility with the TypeScript version ----

fn fixture() -> Value {
    serde_json::from_str(include_str!("fixtures/manifest.json")).unwrap()
}

#[test]
fn canonical_json_matches_typescript_byte_for_byte() {
    for case in fixture()["canonical"].as_array().unwrap() {
        assert_eq!(canonical_json(&case["value"]), case["text"].as_str().unwrap());
    }
}

#[test]
fn signs_the_same_manifest_with_the_same_signature_as_typescript() {
    let f = fixture();
    let signed =
        sign_manifest(&f["signed"]["manifest"], f["privateKey"].as_str().unwrap()).unwrap();
    assert_eq!(signed.signature, f["signed"]["signature"]);
}

#[test]
fn reads_a_typescript_manifest_and_keeps_and_drops_the_same_entries() {
    let f = fixture();
    let v = verify_manifest(&f["signed"], f["publicKey"].as_str().unwrap()).unwrap();
    let want = &f["verified"];
    assert_eq!(serde_json::to_value(&v.tracks).unwrap(), want["tracks"]);
    assert_eq!(json!(v.warnings), want["warnings"]);
    assert_eq!(json!(v.blocked), want["blocked"]);
    assert_eq!(serde_json::to_value(&v.channel).unwrap(), want["manifest"]["channel"]);
}

// ---- encoding ----

#[test]
fn canonical_json_is_independent_of_key_order() {
    assert_eq!(canonical_json(&json!({"b": 1, "a": 2})), r#"{"a":2,"b":1}"#);
}

#[test]
fn base64url_round_trips_and_accepts_padding() {
    let b = [0, 250, 251, 252, 253, 254, 255, 1];
    assert_eq!(b64url_decode(&b64url_encode(&b)).unwrap(), b);
    assert_eq!(b64url_decode("-_8=").unwrap(), b64url_decode("-_8").unwrap());
    assert!(b64url_decode("not base64!").is_none());
}

#[test]
fn printing_keys_never_shows_the_private_half() {
    let k = keys();
    let shown = format!("{k:?}");
    assert!(shown.contains(&k.public_key) && !shown.contains(&k.private_key));
}

// ---- verification ----

#[test]
fn accepts_a_correctly_signed_manifest() {
    let v = round_trip(vec![plain(1), plain(2)], vec![]);
    assert_eq!(v.tracks[0].id, format!("{:040x}", 1));
    assert_eq!(v.tracks[0].license, "CC-BY-4.0");
    assert_eq!(titles(&v), ["Song 1", "Song 2"]);
}

#[test]
fn rejects_any_tampering_with_the_signed_content() {
    let k = keys();
    let m = manifest(&k.public_key, vec![plain(1)], vec![]);
    let signed = as_json(&sign_manifest(&m, &k.private_key).unwrap());
    let edits: [fn(&mut Value); 4] = [
        |m| m["tracks"][0]["license"] = json!("CC0"),
        |m| m["tracks"].as_array_mut().unwrap().push(plain(9)),
        |m| m["seq"] = json!(2),
        |m| m["extra"] = json!("unknown fields are signed too"),
    ];
    for edit in edits {
        let mut evil = signed.clone();
        edit(&mut evil["manifest"]);
        assert_eq!(code(&evil, &k.public_key), ManifestErrorCode::BadSignature);
    }
}

#[test]
fn rejects_a_manifest_signed_by_another_key_even_if_it_claims_the_pinned_one() {
    let (k, other) = (keys(), keys());
    let claims_ours = manifest(&k.public_key, vec![plain(1)], vec![]);
    let forged = sign_manifest(&claims_ours, &other.private_key).unwrap();
    assert_eq!(code(&as_json(&forged), &k.public_key), ManifestErrorCode::BadSignature);
    let theirs = manifest(&other.public_key, vec![plain(1)], vec![]);
    let honest = sign_manifest(&theirs, &other.private_key).unwrap();
    assert_eq!(code(&as_json(&honest), &k.public_key), ManifestErrorCode::WrongKey);
}

#[test]
fn rejects_junk_without_panicking() {
    let k = keys();
    for junk in [
        json!(null),
        json!(5),
        json!("x"),
        json!({}),
        json!([1]),
        json!({"manifest": {}, "signature": 1}),
        json!({"manifest": {"v": 2, "channel": {}}, "signature": "a"}),
        json!({"manifest": {"v": 1, "channel": []}, "signature": "a"}),
        json!({"manifest": manifest(&k.public_key, vec![], vec![]), "signature": "AAAA"}),
        json!({"manifest": manifest(&k.public_key, vec![], vec![]), "signature": "###"}),
    ] {
        assert!(verify_manifest(&junk, &k.public_key).is_err(), "{junk}");
    }
    let m = manifest("short", vec![], vec![]);
    assert!(verify_manifest(&json!({"manifest": m, "signature": "AAAA"}), "short").is_err());
}

#[test]
fn refuses_to_sign_with_a_key_that_is_not_one() {
    for bad in ["", "AAAA", "###"] {
        assert!(sign_manifest(&json!({}), bad).is_err());
    }
}

#[test]
fn drops_entries_without_a_valid_license_source_hash_or_size() {
    let v = round_trip(
        vec![
            track(1, json!({"license": "All-Rights-Reserved"})),
            track(2, json!({"licenseUrl": "javascript:alert(1)"})),
            track(3, json!({"sourceUrl": ""})),
            track(4, json!({"infohash": "xyz"})),
            track(5, json!({"sizeBytes": -1})),
            plain(6),
            json!("not an object"),
            track(7, json!({"durationS": 0})),
        ],
        vec![],
    );
    assert_eq!(titles(&v), ["Song 6"]);
    assert_eq!(v.warnings.len(), 7);
}

#[test]
fn accepts_every_shared_format_and_drops_unknown_ones() {
    let v = round_trip(
        vec![
            track(1, json!({"format": "flac", "bitrateKbps": 2800})),
            track(2, json!({"format": "mp3", "bitrateKbps": 320})),
            plain(3),
            track(4, json!({"format": "wav"})),
        ],
        vec![],
    );
    let formats: Vec<_> = v.tracks.iter().map(|t| t.format.name()).collect();
    assert_eq!(formats, ["flac", "mp3", "aac"]);
    assert_eq!(v.warnings.len(), 1);
}

#[test]
fn strips_unsafe_optional_urls() {
    let v = round_trip(
        vec![track(
            1,
            json!({"webSeedUrl": "file:///etc/passwd", "torrentUrl": "https://ok.example/a"}),
        )],
        vec![],
    );
    assert_eq!(v.tracks[0].web_seed_url, None);
    assert_eq!(v.tracks[0].torrent_url.as_deref(), Some("https://ok.example/a"));
}

#[test]
fn applies_the_blocklist_and_exposes_it() {
    let hash = format!("{:064x}", 0xabc);
    let v = round_trip(vec![plain(1), plain(0xabc)], vec![hash.to_uppercase()]);
    assert_eq!(titles(&v), ["Song 1"]);
    assert!(v.blocked.contains(&hash));
}

#[test]
fn removes_duplicate_infohashes() {
    assert_eq!(
        round_trip(vec![plain(1), track(1, json!({"title": "dup"}))], vec![]).tracks.len(),
        1
    );
}

#[test]
fn a_source_must_be_a_web_link_or_the_own_work_marker() {
    let ok =
        |s: &str| round_trip(vec![track(1, json!({"sourceUrl": s}))], vec![]).tracks.len() == 1;
    assert!(ok("https://example.org/song") && ok(SELF_SOURCE));
    for bad in ["javascript:alert(1)", "self:other", "self:own-work ", "data:text/html,x", ""] {
        assert!(!ok(bad), "{bad}");
    }
}

// ---- mirrors ----

#[test]
fn keeps_a_valid_signed_list_of_mirrors_in_order() {
    let mirrors = ["https://b.example/s.m4a", "https://c.example/s.m4a"];
    let v = round_trip(vec![track(1, json!({"mirrors": mirrors}))], vec![]);
    assert_eq!(v.tracks[0].mirrors, mirrors);
    assert!(round_trip(vec![plain(1)], vec![]).tracks[0].mirrors.is_empty());
}

#[test]
fn drops_an_entry_whose_mirror_list_is_malformed() {
    let too_many: Vec<_> = (0..=MAX_MIRRORS).map(|i| format!("https://m{i}.example/s")).collect();
    for mirrors in [
        json!("https://b.example/s.m4a"),
        json!(["javascript:alert(1)"]),
        json!(["https://ok.example/s", "file:///etc/passwd"]),
        json!([format!("https://x.example/{}", "a".repeat(2100))]),
        json!(too_many),
        json!(null),
    ] {
        let v = round_trip(vec![track(1, json!({"mirrors": mirrors}))], vec![]);
        assert!(v.tracks.is_empty() && v.warnings[0].contains("mirror"), "{mirrors}");
    }
}

#[test]
fn web_seed_urls_lists_the_primary_first_without_duplicates() {
    let (a, b) = ("https://a.example/s", "https://b.example/s");
    assert_eq!(web_seed_urls(Some(a), &[b, a, "ftp://c.example/s"]), [a, b]);
    assert_eq!(web_seed_urls(None, &[b]), [b]);
    assert!(web_seed_urls::<&str>(None, &[]).is_empty());
}

// ---- loudness ----

#[test]
fn keeps_a_measured_loudness_rounded_to_a_tenth() {
    let v = round_trip(vec![track(1, json!({"loudnessLufs": -9.04}))], vec![]);
    assert_eq!(v.tracks[0].loudness_lufs, Some(-9.0));
    assert_eq!(round_trip(vec![plain(1)], vec![]).tracks[0].loudness_lufs, None);
}

#[test]
fn drops_an_entry_whose_loudness_is_not_a_possible_measurement() {
    for bad in [json!(5), json!(-71), json!("loud"), json!(null)] {
        let v = round_trip(vec![track(1, json!({"loudnessLufs": bad}))], vec![]);
        assert!(v.tracks.is_empty() && v.warnings[0].contains("loudness"), "{bad}");
    }
}
