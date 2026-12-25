//! `catalog/seed.json`, the publisher's list of songs (see `catalog/README.md`).

use std::path::Path;

use anyhow::Result;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use swarmplay_core::{js, manifest::web_seed_urls, types::AudioFormat};

use crate::files::{Access, read_json, read_json_if_there, write_json};

/// One song. The fields are in the order the tools write them.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeedTrack {
    pub id: String,
    pub slug: String,
    pub title: String,
    pub artist: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub album: Option<String>,
    #[serde(serialize_with = "js::ser_number")]
    pub duration_s: f64,
    pub format: AudioFormat,
    #[serde(serialize_with = "js::ser_number")]
    pub bitrate_kbps: f64,
    pub license: String,
    pub license_url: String,
    pub source_url: String,
    /// Path of the audio file, from the repository root.
    pub file: String,
    // These are null until the catalog is built.
    #[serde(default)]
    pub infohash: Option<String>,
    #[serde(default)]
    pub sha256: Option<String>,
    #[serde(default)]
    pub size_bytes: Option<u64>,
    #[serde(default)]
    pub torrent_url: Option<String>,
    #[serde(default)]
    pub web_seed_url: Option<String>,
    /// Integrated loudness in LUFS, measured with ffmpeg.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        serialize_with = "js::ser_opt_number"
    )]
    pub loudness_lufs: Option<f64>,
    /// More https addresses serving the same bytes (`docs/multi-source.md`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub mirrors: Vec<String>,
    /// Fields this version does not know. They are kept when the file is written again.
    #[serde(flatten)]
    pub other: Map<String, Value>,
}

impl SeedTrack {
    /// Every address of the song, primary first.
    pub fn web_seed_urls(&self) -> Vec<String> {
        web_seed_urls(self.web_seed_url.as_deref(), &self.mirrors)
    }

    /// The name of the audio file without its folder.
    pub fn file_name(&self) -> &str {
        self.file.rsplit('/').next().unwrap_or(&self.file)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SeedFile {
    pub version: u32,
    pub tracks: Vec<SeedTrack>,
}

impl Default for SeedFile {
    fn default() -> Self {
        Self { version: 1, tracks: Vec::new() }
    }
}

impl SeedFile {
    pub fn read(path: &Path) -> Result<Self> {
        read_json(path)
    }

    /// An empty list when there is no file yet.
    pub fn read_or_new(path: &Path) -> Result<Self> {
        Ok(read_json_if_there(path)?.unwrap_or_default())
    }

    pub fn write(&self, path: &Path) -> Result<()> {
        write_json(path, self, Access::Normal)
    }
}

/// `artist-title` in plain letters, for file names.
pub fn slugify(s: &str) -> String {
    let plain = swarmplay_core::recommend::norm_key(s);
    let words = plain.split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| !w.is_empty());
    let mut slug = words.collect::<Vec<_>>().join("-");
    slug.truncate(48);
    if slug.is_empty() { "song".into() } else { slug }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FILE: &str = r#"{
  "version": 1,
  "tracks": [
    {
      "id": "1",
      "slug": "t",
      "title": "T",
      "artist": "A",
      "durationS": 200,
      "format": "aac",
      "bitrateKbps": 128,
      "license": "CC0",
      "licenseUrl": "https://x",
      "sourceUrl": "https://x",
      "file": "catalog/audio/t.m4a",
      "infohash": null,
      "sha256": null,
      "sizeBytes": null,
      "torrentUrl": null,
      "webSeedUrl": null,
      "loudnessLufs": -14.2,
      "mirrors": [
        "https://m.example/t.m4a"
      ],
      "origin": "generated"
    }
  ]
}
"#;

    #[test]
    fn a_seed_file_survives_a_round_trip_byte_for_byte() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("seed.json");
        std::fs::write(&path, FILE).unwrap();
        let seed = SeedFile::read(&path).unwrap();
        assert_eq!(seed.tracks[0].file_name(), "t.m4a");
        assert_eq!(seed.tracks[0].other["origin"], "generated");
        seed.write(&path).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), FILE);
        assert_eq!(SeedFile::read_or_new(&dir.path().join("none")).unwrap(), SeedFile::default());
    }

    #[test]
    fn makes_file_names_from_any_title() {
        assert_eq!(slugify("Beyoncé - Déjà Vu!"), "beyonce-deja-vu");
        assert_eq!(slugify("日本"), "song");
        assert_eq!(slugify(&"long ".repeat(30)).len(), 48);
    }
}
