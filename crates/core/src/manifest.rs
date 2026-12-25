//! Signed catalog manifests, the database-free replacement for a central catalog.
//!
//! A channel publisher signs a manifest (Ed25519) that lists tracks, each with its license and source, and a
//! blocklist of banned content hashes. Every device keeps a verified copy and searches it locally. The app
//! trusts a channel only through a pinned public key: an unsigned, edited or wrongly signed manifest is
//! rejected, and an entry without its license fields is dropped (`CLAUDE.md` rule 1).

use std::collections::{BTreeSet, HashSet};

use base64::{
    Engine,
    alphabet::URL_SAFE,
    engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig},
};
use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use thiserror::Error;

use crate::{
    hash::{is_infohash_hex, is_sha256_hex},
    js,
    licenses::{clean_text, is_allowed_license, is_http_url, is_valid_source},
    loudness::{MAX_LOUDNESS_LUFS, MIN_LOUDNESS_LUFS},
    types::{AudioFormat, CatalogTrack, TrackStatus},
};

pub const MANIFEST_VERSION: u64 = 1;
pub const MAX_TRACKS: usize = 5000;
pub const MAX_BLOCKED: usize = 100_000;
/// Mirrors per song, on top of the primary web seed.
pub const MAX_MIRRORS: usize = 8;
const MAX_SIZE_BYTES: f64 = 200.0 * 1024.0 * 1024.0;
const MAX_DURATION_S: f64 = 60.0 * 60.0;

/// One catalog entry as the publisher signs it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestTrack {
    pub title: String,
    pub artist: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub album: Option<String>,
    #[serde(serialize_with = "js::ser_number")]
    pub duration_s: f64,
    pub infohash: String,
    pub sha256: String,
    pub size_bytes: u64,
    pub format: AudioFormat,
    #[serde(serialize_with = "js::ser_number")]
    pub bitrate_kbps: f64,
    pub license: String,
    pub license_url: String,
    pub source_url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cover_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub web_seed_url: Option<String>,
    /// Mirrors of `web_seed_url` (same bytes), in the order to try them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub mirrors: Vec<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        serialize_with = "js::ser_opt_number"
    )]
    pub loudness_lufs: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub torrent_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelInfo {
    pub name: String,
    /// Raw Ed25519 public key, base64url.
    pub public_key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// Where "report this track" goes: an http(s) page or a `mailto:` link.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub report_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub v: u64,
    pub channel: ChannelInfo,
    /// Monotonic version. Devices refuse to go backwards (anti-rollback).
    pub seq: u64,
    pub updated_at: String,
    pub tracks: Vec<ManifestTrack>,
    /// SHA-256 hashes that must never be fetched, seeded or kept.
    pub blocked: Vec<String>,
}

/// A manifest with its signature. The manifest stays raw JSON, because the signature covers every field in
/// it, including fields this version does not know.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SignedManifest {
    pub manifest: Value,
    /// Ed25519 signature over `canonical_json(manifest)`, base64url.
    pub signature: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ManifestErrorCode {
    Malformed,
    UnsupportedVersion,
    WrongKey,
    BadSignature,
}

#[derive(Debug, Clone, PartialEq, Eq, Error)]
#[error("{message}")]
pub struct ManifestError {
    pub code: ManifestErrorCode,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct VerifiedManifest {
    pub channel: ChannelInfo,
    pub seq: u64,
    pub updated_at: String,
    pub tracks: Vec<CatalogTrack>,
    pub blocked: BTreeSet<String>,
    /// Entries that were dropped and why. Shown to the publisher, not the listener.
    pub warnings: Vec<String>,
}

// ---- encoding ----

/// Unpadded output, but padded input is accepted too, as `atob` does.
const B64URL: GeneralPurpose = GeneralPurpose::new(
    &URL_SAFE,
    GeneralPurposeConfig::new()
        .with_encode_padding(false)
        .with_decode_padding_mode(DecodePaddingMode::Indifferent)
        .with_decode_allow_trailing_bits(true),
);

pub fn b64url_encode(bytes: &[u8]) -> String {
    B64URL.encode(bytes)
}

pub fn b64url_decode(s: &str) -> Option<Vec<u8>> {
    B64URL.decode(s).ok()
}

/// Deterministic JSON: sorted keys and no whitespace, so signer and verifier hash the same bytes however the
/// file was formatted. It must match the TypeScript version byte for byte: keys sort by UTF-16 code units
/// and numbers print as JavaScript prints them.
pub fn canonical_json(value: &Value) -> String {
    let mut out = String::new();
    write_canonical(value, &mut out);
    out
}

fn write_canonical(value: &Value, out: &mut String) {
    match value {
        // JavaScript has only doubles, so a longer integer is rounded here just as `JSON.parse` rounds it.
        Value::Number(n) => out.push_str(&js::number_to_string(n.as_f64().unwrap_or(0.0))),
        Value::Array(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_canonical(item, out);
            }
            out.push(']');
        }
        Value::Object(map) => {
            let mut entries: Vec<_> = map.iter().collect();
            entries.sort_by(|(a, _), (b, _)| a.encode_utf16().cmp(b.encode_utf16()));
            out.push('{');
            for (i, (key, item)) in entries.into_iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push_str(&Value::from(key.as_str()).to_string());
                out.push(':');
                write_canonical(item, out);
            }
            out.push('}');
        }
        Value::Null | Value::Bool(_) | Value::String(_) => out.push_str(&value.to_string()),
    }
}

// ---- keys and signing (publisher side) ----

/// The channel's key pair as `channel.key.json` stores it.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelKeys {
    /// Raw public key, base64url.
    pub public_key: String,
    /// PKCS#8 private key, base64url. Never log it.
    pub private_key: String,
}

impl std::fmt::Debug for ChannelKeys {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ChannelKeys").field("public_key", &self.public_key).finish_non_exhaustive()
    }
}

/// The fixed start of every PKCS#8 v1 Ed25519 key; the 32-byte seed follows.
const PKCS8_PREFIX: [u8; 16] = [
    0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
];

pub fn generate_channel_keys() -> Result<ChannelKeys, getrandom::Error> {
    let mut seed = [0; 32];
    getrandom::fill(&mut seed)?;
    let public = SigningKey::from_bytes(&seed).verifying_key();
    Ok(ChannelKeys {
        public_key: b64url_encode(public.as_bytes()),
        private_key: b64url_encode(&[&PKCS8_PREFIX[..], &seed].concat()),
    })
}

#[derive(Debug, Clone, Error)]
pub enum SignError {
    #[error("The channel key is not a valid Ed25519 private key.")]
    BadKey,
    #[error("The manifest cannot be written as JSON: {0}")]
    Json(String),
}

pub fn sign_manifest(
    manifest: &impl Serialize,
    private_key: &str,
) -> Result<SignedManifest, SignError> {
    let manifest = serde_json::to_value(manifest).map_err(|e| SignError::Json(e.to_string()))?;
    let der = b64url_decode(private_key).ok_or(SignError::BadKey)?;
    let seed = der.strip_prefix(&PKCS8_PREFIX).and_then(|s| <&[u8; 32]>::try_from(s).ok());
    let key = SigningKey::from_bytes(seed.ok_or(SignError::BadKey)?);
    let signature = key.sign(canonical_json(&manifest).as_bytes());
    Ok(SignedManifest { manifest, signature: b64url_encode(&signature.to_bytes()) })
}

// ---- verification (every device) ----

fn text(v: Option<&Value>, max: usize) -> Option<String> {
    let s = v?.as_str().filter(|s| js::utf16_len(s) <= max)?;
    Some(clean_text(s)).filter(|t| !t.is_empty())
}

fn http_url(v: Option<&Value>) -> Option<String> {
    v?.as_str().filter(|s| is_http_url(s)).map(str::to_owned)
}

/// Mirrors are optional, but the list is signed: a malformed one means the publisher's tooling is broken, so
/// the entry is dropped with a warning and not half-used.
fn parse_mirrors(v: Option<&Value>) -> Result<Vec<String>, String> {
    let Some(v) = v else { return Ok(Vec::new()) };
    let list = v.as_array().ok_or("mirrors must be a list")?;
    if list.len() > MAX_MIRRORS {
        return Err(format!("at most {MAX_MIRRORS} mirrors"));
    }
    list.iter()
        .map(|m| http_url(Some(m)).ok_or_else(|| "every mirror must be an http(s) URL".to_owned()))
        .collect()
}

/// A loudness outside the range a measurement can give means broken tooling. The entry is dropped, so a
/// bogus number can never mute or blast a song.
fn parse_loudness(v: Option<&Value>) -> Result<Option<f64>, String> {
    let Some(v) = v else { return Ok(None) };
    match v.as_f64() {
        Some(x) if (MIN_LOUDNESS_LUFS..=MAX_LOUDNESS_LUFS).contains(&x) => {
            Ok(Some(js::round(x * 10.0) / 10.0))
        }
        _ => Err(format!(
            "loudnessLufs must be a number from {MIN_LOUDNESS_LUFS} to {MAX_LOUDNESS_LUFS}"
        )),
    }
}

/// Validate one entry: the clean track, or the reason it was rejected.
fn parse_track(raw: &Value) -> Result<CatalogTrack, String> {
    let raw: &Map<String, Value> = raw.as_object().ok_or("not an object")?;
    let get = |k: &str| raw.get(k);
    let (Some(title), Some(artist)) = (text(get("title"), 200), text(get("artist"), 200)) else {
        return Err("title and artist are required".into());
    };
    let lower = |k| get(k).and_then(Value::as_str).unwrap_or_default().to_lowercase();
    let (infohash, sha256) = (lower("infohash"), lower("sha256"));
    if !is_infohash_hex(&infohash) {
        return Err("bad infohash".into());
    }
    if !is_sha256_hex(&sha256) {
        return Err("bad sha256".into());
    }
    // Hard rule: no license, no listing.
    let license = match get("license") {
        Some(Value::String(l)) if is_allowed_license(l) => l.clone(),
        Some(Value::String(l)) => return Err(format!("license \"{l}\" is not allowed")),
        Some(other) => return Err(format!("license \"{other}\" is not allowed")),
        None => return Err("license \"undefined\" is not allowed".into()),
    };
    let license_url = http_url(get("licenseUrl")).ok_or("licenseUrl must be an http(s) URL")?;
    let source_url = get("sourceUrl")
        .and_then(Value::as_str)
        .filter(|s| is_valid_source(s))
        .ok_or("sourceUrl must be an http(s) URL or the own-work marker")?;
    let positive = |k: &str, max: f64| {
        get(k).and_then(Value::as_f64).filter(|x| *x > 0.0 && *x <= max).ok_or(format!("bad {k}"))
    };
    let size = positive("sizeBytes", MAX_SIZE_BYTES)?;
    if size.fract() != 0.0 {
        return Err("bad sizeBytes".into());
    }
    let duration_s = js::round(positive("durationS", MAX_DURATION_S)?);
    let bitrate_kbps = js::round(positive("bitrateKbps", 10_000.0)?);
    let format = get("format")
        .and_then(Value::as_str)
        .and_then(AudioFormat::from_name)
        .ok_or("bad format")?;
    let mirrors = parse_mirrors(get("mirrors"))?;
    let loudness_lufs = parse_loudness(get("loudnessLufs"))?;
    Ok(CatalogTrack {
        // The infohash is the identity of a track everywhere on the device.
        id: infohash.clone(),
        title,
        artist,
        album: text(get("album"), 200),
        duration_s,
        infohash,
        sha256,
        size_bytes: size as u64,
        format,
        bitrate_kbps,
        license,
        license_url: Some(license_url),
        source_url: Some(source_url.to_owned()),
        cover_url: http_url(get("coverUrl")),
        web_seed_url: http_url(get("webSeedUrl")),
        mirrors,
        torrent_url: http_url(get("torrentUrl")),
        loudness_lufs,
        uploader_id: None,
        status: TrackStatus::Active,
        play_count: 0,
    })
}

/// Every HTTP address of a song: primary first, then mirrors, without duplicates. All callers read sources
/// through this one function, so the order is the same everywhere.
pub fn web_seed_urls<S: AsRef<str>>(primary: Option<&str>, mirrors: &[S]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for u in primary.into_iter().chain(mirrors.iter().map(AsRef::as_ref)) {
        if is_http_url(u) && !out.iter().any(|x| x == u) {
            out.push(u.to_owned());
        }
    }
    out
}

impl CatalogTrack {
    pub fn web_seed_urls(&self) -> Vec<String> {
        web_seed_urls(self.web_seed_url.as_deref(), &self.mirrors)
    }
}

/// `None` when the key or signature cannot be read, otherwise whether the signature is right.
fn check_signature(manifest: &Value, signature: &str, public_key: &str) -> Option<bool> {
    let key: [u8; 32] = b64url_decode(public_key)?.try_into().ok()?;
    let key = VerifyingKey::from_bytes(&key).ok()?;
    let Ok(signature) = Signature::from_slice(&b64url_decode(signature)?) else {
        return Some(false);
    };
    Some(key.verify(canonical_json(manifest).as_bytes(), &signature).is_ok())
}

/// Verify a downloaded manifest against the pinned public key of the channel the user subscribed to.
/// Untrusted data gives a typed error and never panics.
pub fn verify_manifest(input: &Value, pinned: &str) -> Result<VerifiedManifest, ManifestError> {
    use ManifestErrorCode::{BadSignature, Malformed, UnsupportedVersion, WrongKey};
    let bad = |code, message: &str| ManifestError { code, message: message.to_owned() };

    let (Some(m), Some(signature)) = (input["manifest"].as_object(), input["signature"].as_str())
    else {
        return Err(bad(Malformed, "Not a signed manifest."));
    };
    let field = |k: &str| m.get(k).unwrap_or(&Value::Null);
    if field("v").as_f64() != Some(MANIFEST_VERSION as f64) {
        return Err(bad(
            UnsupportedVersion,
            &format!("Unsupported manifest version {}.", field("v")),
        ));
    }
    let channel = field("channel");
    match channel["publicKey"].as_str() {
        None => return Err(bad(Malformed, "Missing channel key.")),
        Some(key) if key != pinned => {
            return Err(bad(
                WrongKey,
                "This manifest is signed by a different key than the one you subscribed to.",
            ));
        }
        Some(_) => {}
    }
    let (tracks, blocked_raw) = match (field("tracks").as_array(), field("blocked").as_array()) {
        (Some(t), Some(b)) if t.len() <= MAX_TRACKS && b.len() <= MAX_BLOCKED => (t, b),
        _ => return Err(bad(Malformed, "Bad track or blocklist size.")),
    };
    let Some(seq) = field("seq").as_f64().filter(|s| s.fract() == 0.0 && *s >= 0.0) else {
        return Err(bad(Malformed, "Bad sequence number."));
    };
    match check_signature(&input["manifest"], signature, pinned) {
        None => return Err(bad(BadSignature, "Could not check the signature.")),
        Some(false) => {
            return Err(bad(
                BadSignature,
                "The signature does not match: the manifest was altered or is not from this channel.",
            ));
        }
        Some(true) => {}
    }

    let blocked: BTreeSet<String> = blocked_raw
        .iter()
        .filter_map(|h| h.as_str().map(str::to_lowercase))
        .filter(|h| is_sha256_hex(h))
        .collect();
    let mut verified = VerifiedManifest {
        channel: ChannelInfo {
            name: text(channel.get("name"), 80).unwrap_or_else(|| "Unnamed channel".into()),
            public_key: pinned.to_owned(),
            description: text(channel.get("description"), 500),
            report_url: channel["reportUrl"].as_str().filter(|u| is_report_url(u)).map(Into::into),
        },
        seq: seq as u64,
        updated_at: js::utf16_prefix(field("updatedAt").as_str().unwrap_or_default(), 40).into(),
        tracks: Vec::new(),
        blocked,
        warnings: Vec::new(),
    };
    let mut seen = HashSet::new();
    for (i, raw) in tracks.iter().enumerate() {
        let problem = match parse_track(raw) {
            Err(e) => e,
            Ok(t) if verified.blocked.contains(&t.sha256) => "hash is on the blocklist".into(),
            Ok(t) if !seen.insert(t.infohash.clone()) => "duplicate infohash".into(),
            Ok(t) => {
                verified.tracks.push(t);
                continue;
            }
        };
        verified.warnings.push(format!("track #{i}: {problem}"));
    }
    Ok(verified)
}

fn is_report_url(u: &str) -> bool {
    is_http_url(u)
        || u.strip_prefix("mailto:").is_some_and(|a| !a.is_empty() && !a.contains(js::is_space))
}
