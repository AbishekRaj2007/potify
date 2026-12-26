//! Adding a song and taking one down, with the checks of `swarmplay catalog push-butterdb`: license and
//! source required (rule 1), blocked files refused (rule 5), names from the content, stable infohashes.

use anyhow::Result;
use serde::{Deserialize, Serialize};
use swarmplay_core::{
    audio_format::{AUDIO_HEAD_BYTES, format_mismatch},
    hash::{is_sha256_hex, sha256_hex},
    js,
    licenses::{ALLOWED_LICENSES, SELF_SOURCE, is_allowed_license, is_http_url, license_url},
    types::AudioFormat,
};

use super::{Studio, refuse};
use crate::{
    butterdb::push_track,
    catalog_sign::{read_blocked, sign_catalog},
    files::{Access, write_file, write_json},
    loudness_file::measure_file_loudness,
    random::uuid,
    seed_file::{SeedFile, SeedTrack, slugify},
};

/// The formats the catalog can play, by file extension.
pub fn format_of_file(name: &str) -> Option<(AudioFormat, String)> {
    let ext = name.rsplit_once('.')?.1.to_lowercase();
    let format = match ext.as_str() {
        "ogg" => AudioFormat::Opus,
        "m4a" | "mp3" | "flac" => AudioFormat::ALL.into_iter().find(|f| f.ext() == ext)?,
        _ => return None,
    };
    Some((format, ext))
}

/// What the publisher says about a new song.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NewSong {
    pub file_name: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration_s: f64,
    pub bitrate_kbps: f64,
    pub license: String,
    /// Needed only for a license without a standard link.
    pub license_url: String,
    /// The song's own page. Empty is fine only with `own_work`.
    pub source_url: String,
    /// The publisher confirms that this is their own work and that they hold the rights.
    pub own_work: bool,
}

/// Check the publisher's details and make a catalog entry from them, still without its file.
pub fn new_track(m: &NewSong) -> Result<(SeedTrack, String)> {
    let Some((format, ext)) = format_of_file(&m.file_name) else {
        refuse!("Use an .m4a, .mp3, .flac or .ogg file.");
    };
    let (title, artist, album) = (m.title.trim(), m.artist.trim(), m.album.trim());
    if title.is_empty() || artist.is_empty() {
        refuse!("Title and artist are required.");
    }
    if !is_allowed_license(&m.license) {
        refuse!("License must be one of: {}.", ALLOWED_LICENSES.join(", "));
    }
    let given = Some(m.license_url.trim()).filter(|u| !u.is_empty());
    let Some(license_url) = given.or(license_url(&m.license)).filter(|u| is_http_url(u)) else {
        refuse!("A license link (http/https) is required.");
    };
    // Rule 1: every song says where it came from.
    let source_url = match m.source_url.trim() {
        "" if m.own_work => SELF_SOURCE,
        "" => refuse!("Add a source link, or tick \"This is my own work\" to publish without one."),
        url if is_http_url(url) => url,
        _ => refuse!("The source link must be an http/https address."),
    };
    let positive = |n: f64| n.is_finite() && n > 0.0;
    if !positive(m.duration_s) || !positive(m.bitrate_kbps) {
        refuse!("Duration and bitrate must be positive numbers.");
    }
    let track = SeedTrack {
        id: uuid(),
        slug: slugify(&format!("{artist}-{title}")),
        title: title.into(),
        artist: artist.into(),
        album: Some(album.to_owned()).filter(|a| !a.is_empty()),
        duration_s: js::round(m.duration_s),
        format,
        bitrate_kbps: js::round(m.bitrate_kbps),
        license: m.license.clone(),
        license_url: license_url.into(),
        source_url: source_url.into(),
        file: String::new(),
        infohash: None,
        sha256: None,
        size_bytes: None,
        torrent_url: None,
        web_seed_url: None,
        loudness_lufs: None,
        mirrors: Vec::new(),
        other: Default::default(),
    };
    Ok((track, ext))
}

/// Give the song a slug that no other song has. The slug names its file, and the name is in the infohash.
pub fn unique_slug(seed: &SeedFile, wanted: &str) -> String {
    let free = |s: &String| seed.tracks.iter().all(|t| t.slug != *s);
    let numbered = (2..).map(|n| format!("{wanted}-{n}"));
    std::iter::once(wanted.to_owned()).chain(numbered).find(free).unwrap_or_default()
}

#[derive(Debug, Serialize)]
pub struct Added {
    pub slug: String,
    pub sha256: String,
    pub uploaded: bool,
}

pub async fn add_song(studio: &Studio, m: &NewSong, data: &[u8]) -> Result<Added> {
    let cfg = &studio.cfg;
    let (mut t, ext) = new_track(m)?;
    if data.is_empty() {
        refuse!("The file is empty.");
    }
    // The bytes must be what the name claims, or listeners get a wrong type (Safari refuses it).
    if let Some(problem) = format_mismatch(&data[..data.len().min(AUDIO_HEAD_BYTES)], t.format) {
        refuse!("{problem}");
    }
    let sha256 = sha256_hex(data);
    if read_blocked(cfg)?.contains(&sha256) {
        refuse!("This file is on the blocklist and will not be stored.");
    }
    let mut seed = SeedFile::read_or_new(&cfg.seed_json)?;
    if seed.tracks.iter().any(|t| t.sha256.as_ref() == Some(&sha256)) {
        refuse!("This song is already in the catalog.");
    }

    t.slug = unique_slug(&seed, &t.slug);
    let path = cfg.library_dir.join(format!("{}.{ext}", t.slug));
    write_file(&path, data, Access::Normal)?;
    t.file = path.strip_prefix(&cfg.repo_root).unwrap_or(&path).to_string_lossy().into_owned();
    t.loudness_lufs = measure_file_loudness(&cfg.ffmpeg, &path).await;
    let pushed = push_track(&studio.s3, &studio.store, &mut t, &path, &cfg.trackers).await?;
    let slug = t.slug.clone();
    seed.tracks.push(t);
    seed.write(&cfg.seed_json)?;
    sign_catalog(cfg)?;
    Ok(Added { slug, sha256, uploaded: pushed.uploaded })
}

#[derive(Debug, Serialize)]
pub struct TakenDown {
    pub blocked: bool,
    pub deleted: Vec<String>,
}

/// Take a song down. The blocklist does it: every device drops the song at its next catalog update.
/// Deleting it from the bucket is extra, and needs a key that may delete.
pub async fn block_song(studio: &Studio, sha256: &str, delete: bool) -> Result<TakenDown> {
    if !is_sha256_hex(sha256) {
        refuse!("Not a SHA-256 hash.");
    }
    let mut blocked = read_blocked(&studio.cfg)?;
    if !blocked.iter().any(|b| b == sha256) {
        blocked.push(sha256.to_owned());
        write_json(&studio.cfg.blocked_file, &blocked, Access::Normal)?;
    }
    sign_catalog(&studio.cfg)?;
    let mut deleted = Vec::new();
    if delete {
        let bucket = &studio.store.bucket;
        for o in studio.s3.list_objects(bucket).await? {
            if o.key.starts_with(&format!("{sha256}.")) {
                studio.s3.delete_object(bucket, &o.key).await?;
                deleted.push(o.key);
            }
        }
    }
    Ok(TakenDown { blocked: true, deleted })
}

#[cfg(test)]
mod tests {
    use std::fs;

    use serde_json::json;

    use super::*;
    use crate::dashboard::{
        Refused,
        testing::{Project, m4a},
    };

    fn song() -> NewSong {
        NewSong {
            file_name: "song.m4a".into(),
            title: "Song".into(),
            artist: "Band".into(),
            duration_s: 30.0,
            bitrate_kbps: 128.4,
            license: "CC-BY-4.0".into(),
            source_url: "https://example.org/song".into(),
            ..NewSong::default()
        }
    }

    fn assert_refused<T: std::fmt::Debug>(r: Result<T>, message: &str) {
        let e = r.unwrap_err();
        assert!(e.is::<Refused>() && e.to_string().contains(message), "{e}");
    }

    #[test]
    fn a_new_song_needs_a_license_a_source_and_a_playable_format() {
        let (t, ext) = new_track(&song()).unwrap();
        assert_eq!((t.slug.as_str(), t.bitrate_kbps, ext.as_str()), ("band-song", 128.0, "m4a"));
        assert_eq!(t.license_url, "https://creativecommons.org/licenses/by/4.0/");
        let bad = |m: NewSong, message| assert_refused(new_track(&m), message);
        bad(NewSong { source_url: String::new(), ..song() }, "own work");
        bad(NewSong { source_url: "ftp://x/y".into(), ..song() }, "http");
        bad(NewSong { license: "All rights reserved".into(), ..song() }, "License must be");
        bad(NewSong { license: "artist-granted".into(), ..song() }, "license link");
        bad(NewSong { file_name: "a.wav".into(), ..song() }, "m4a");
        bad(NewSong { artist: " ".into(), ..song() }, "artist");
        bad(NewSong { duration_s: f64::NAN, ..song() }, "Duration");
    }

    #[test]
    fn own_work_is_recorded_only_when_there_is_no_link() {
        let source = |m: NewSong| new_track(&m).unwrap().0.source_url;
        assert_eq!(
            source(NewSong { source_url: " ".into(), own_work: true, ..song() }),
            SELF_SOURCE
        );
        assert_eq!(source(NewSong { own_work: true, ..song() }), "https://example.org/song");
    }

    #[tokio::test]
    async fn adds_a_song_once_and_signs_the_catalog() {
        let p = Project::new();
        let data = m4a("audio bytes ");
        let out = add_song(&p.studio, &song(), &data).await.unwrap();
        assert_eq!(out.sha256, sha256_hex(&data));
        assert_eq!(p.web.stored().len(), 2);
        let t = &p.songs()[0];
        assert_eq!((t.file.as_str(), t.loudness_lufs), ("catalog/audio/band-song.m4a", None));
        assert_eq!(fs::read(p.path(&t.file)).unwrap(), data);
        assert_eq!(p.catalog()["manifest"]["tracks"][0]["sha256"], json!(out.sha256));
        assert_refused(add_song(&p.studio, &song(), &data).await, "already in the catalog");
        // The same name with other bytes gets its own file.
        let other = add_song(&p.studio, &song(), &m4a("other")).await.unwrap();
        assert_eq!(other.slug, "band-song-2");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn records_the_measured_loudness() {
        let mut p = Project::new();
        // An ffmpeg that always decodes to a second of loud noise.
        let ffmpeg = p.path("ffmpeg");
        let pcm: Vec<u8> = (0..96_000)
            .flat_map(|i| (if i % 4 < 2 { 0.5f32 } else { -0.5 }).to_le_bytes())
            .collect();
        fs::write(p.path("pcm"), pcm).unwrap();
        fs::write(&ffmpeg, format!("#!/bin/sh\ncat {}\n", p.path("pcm").display())).unwrap();
        fs::set_permissions(&ffmpeg, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        p.studio.cfg.ffmpeg = ffmpeg;
        add_song(&p.studio, &song(), &m4a("loud")).await.unwrap();
        assert!(p.songs()[0].loudness_lufs.is_some());
    }

    #[tokio::test]
    async fn refuses_wrong_formats_and_blocked_files_before_storing_anything() {
        let p = Project::new();
        let flac = NewSong { file_name: "song.flac".into(), ..song() };
        let wav = b"RIFF\x24\0\0\0WAVEfmt xxxxxxxxxxxx";
        assert_refused(add_song(&p.studio, &flac, wav).await, "WAV, not flac");
        assert_refused(add_song(&p.studio, &song(), b"not audio").await, "not a recognised audio");
        assert_refused(add_song(&p.studio, &song(), b"").await, "empty");
        let data = m4a("blocked");
        write_json(&p.studio.cfg.blocked_file, &[sha256_hex(&data)], Access::Normal).unwrap();
        assert_refused(add_song(&p.studio, &song(), &data).await, "blocklist");
        assert!(p.web.stored().is_empty() && p.songs().is_empty());
        assert!(!p.studio.cfg.library_dir.exists());
    }

    #[tokio::test]
    async fn blocks_a_song_and_deletes_it_only_when_asked() {
        let p = Project::new();
        let sha = add_song(&p.studio, &song(), &m4a("to remove")).await.unwrap().sha256;
        assert!(block_song(&p.studio, &sha, false).await.unwrap().deleted.is_empty());
        assert_eq!(p.catalog()["manifest"]["blocked"], json!([sha]));
        assert_eq!(block_song(&p.studio, &sha, true).await.unwrap().deleted.len(), 2);
        assert!(p.web.stored().is_empty());
        assert_eq!(read_blocked(&p.studio.cfg).unwrap(), [sha]);
        assert_refused(block_song(&p.studio, "nope", false).await, "SHA-256");
    }
}
