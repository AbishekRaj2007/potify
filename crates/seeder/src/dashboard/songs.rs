//! The Songs screen: what is in the bucket, joined with `seed.json` and the signed catalog.

use std::collections::{BTreeMap, HashSet};

use serde::Serialize;
use swarmplay_core::{hash::is_sha256_hex, s3::S3Object};

use crate::seed_file::SeedTrack;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum SongState {
    /// Stored, and in the signed catalog.
    Published,
    /// Stored, but not in the signed catalog yet.
    Uploaded,
    /// In `seed.json`, not in the bucket.
    NotUploaded,
    /// In the bucket, but nothing in `seed.json` describes it.
    Orphan,
    /// Its hash is on the blocklist.
    Blocked,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SongRow {
    pub title: String,
    pub artist: String,
    pub license: String,
    pub sha256: Option<String>,
    pub size_bytes: Option<u64>,
    pub state: SongState,
    /// Public link of the audio, when it is stored.
    pub url: Option<String>,
    pub has_torrent: bool,
    pub mirrors: Vec<String>,
    /// `null` when not measured, so players leave the song's volume as it is.
    pub loudness_lufs: Option<f64>,
}

pub fn join_songs(
    objects: &[S3Object],
    seed: &[SeedTrack],
    in_catalog: &HashSet<String>,
    blocked: &HashSet<String>,
    public_base: &str,
) -> Vec<SongRow> {
    let torrents: HashSet<&str> =
        objects.iter().filter_map(|o| o.key.strip_suffix(".torrent")).collect();
    let audio: BTreeMap<&str, &S3Object> = objects
        .iter()
        .filter_map(|o| Some((o.key.split_once('.')?, o)))
        .filter(|((sha, ext), _)| is_sha256_hex(sha) && !ext.contains('.'))
        .map(|((sha, _), o)| (sha, o))
        .collect();
    let url = |o: &S3Object| format!("{public_base}/{}", o.key);

    let mut rows = Vec::new();
    for t in seed {
        let sha = t.sha256.as_deref().unwrap_or_default();
        let stored = audio.get(sha);
        rows.push(SongRow {
            title: t.title.clone(),
            artist: t.artist.clone(),
            license: t.license.clone(),
            sha256: t.sha256.clone(),
            size_bytes: stored.map(|o| o.size).or(t.size_bytes),
            state: match stored {
                _ if blocked.contains(sha) => SongState::Blocked,
                None => SongState::NotUploaded,
                Some(_) if in_catalog.contains(sha) => SongState::Published,
                Some(_) => SongState::Uploaded,
            },
            url: stored.map(|o| url(o)),
            has_torrent: stored.is_some_and(|o| torrents.contains(o.key.as_str())),
            mirrors: t.mirrors.clone(),
            loudness_lufs: t.loudness_lufs,
        });
    }
    let known: HashSet<&str> = seed.iter().filter_map(|t| t.sha256.as_deref()).collect();
    rows.extend(audio.into_iter().filter(|(sha, _)| !known.contains(sha)).map(|(sha, o)| {
        SongRow {
            title: o.key.clone(),
            artist: String::new(),
            license: String::new(),
            sha256: Some(sha.to_owned()),
            size_bytes: Some(o.size),
            state: if blocked.contains(sha) { SongState::Blocked } else { SongState::Orphan },
            url: Some(url(o)),
            has_torrent: torrents.contains(o.key.as_str()),
            mirrors: Vec::new(),
            loudness_lufs: None,
        }
    }));
    rows
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dashboard::testing::track;

    #[test]
    fn labels_every_kind_of_song() {
        let sha = |c: &str| c.repeat(64);
        let object = |c: &str, ext: &str, size| S3Object { key: format!("{}{ext}", sha(c)), size };
        let objects = [
            object("a", ".m4a", 10),
            object("a", ".m4a.torrent", 1),
            object("b", ".m4a", 20),
            object("c", ".m4a", 30),
            object("d", ".m4a", 40),
            S3Object { key: "notes.txt".into(), size: 1 },
        ];
        let seed = ["a", "b", "e", "d"].map(|c| SeedTrack { sha256: Some(sha(c)), ..track() });
        let set = |c: &str| HashSet::from([sha(c)]);
        let rows = join_songs(&objects, &seed, &set("a"), &set("d"), "https://h/b");
        let states: Vec<_> = rows.iter().map(|r| r.state).collect();
        use SongState::*;
        assert_eq!(states, [Published, Uploaded, NotUploaded, Blocked, Orphan]);
        assert_eq!(rows[0].url, Some(format!("https://h/b/{}.m4a", sha("a"))));
        assert!(rows[0].has_torrent && !rows[1].has_torrent && rows[2].url.is_none());
        let json = serde_json::to_value(&rows[2]).unwrap();
        assert_eq!((&json["state"], &json["loudnessLufs"]), (&"not-uploaded".into(), &().into()));
    }
}
