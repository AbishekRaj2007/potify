//! The songs that are ready to be seeded.

use std::{collections::HashMap, fs, path::PathBuf, sync::Arc};

use anyhow::{Context, Result, ensure};
use swarmplay_core::hash::sha256_hex;

use crate::{
    catalog_sign::read_blocked,
    config::Config,
    seed_file::{SeedFile, SeedTrack},
    torrent::Metainfo,
};

pub struct Song {
    pub meta: Metainfo,
    pub path: PathBuf,
}

/// Songs by infohash.
pub type Library = HashMap<[u8; 20], Arc<Song>>;

/// Read the catalog and check every file. Songs that cannot be seeded are returned with the reason, and do
/// not stop the others.
///
/// Files are compared with their hashes here, once. A blocked song is never seeded (rule 5 of `CLAUDE.md`).
pub fn load_library(cfg: &Config) -> Result<(Library, Vec<String>)> {
    let blocked = read_blocked(cfg)?;
    let (mut library, mut problems) = (Library::new(), Vec::new());
    for t in &SeedFile::read(&cfg.seed_json)?.tracks {
        if t.sha256.as_ref().is_some_and(|sha| blocked.contains(sha)) {
            continue;
        }
        match load_song(cfg, t) {
            Ok(song) => drop(library.insert(song.meta.infohash, Arc::new(song))),
            Err(e) => problems.push(format!("{}: {e:#}", t.file_name())),
        }
    }
    Ok((library, problems))
}

fn load_song(cfg: &Config, t: &SeedTrack) -> Result<Song> {
    let path = cfg.library_dir.join(t.file_name());
    let data = fs::read(&path).context("no audio file")?;
    let torrent = cfg.torrents_dir.join(format!("{}.torrent", t.file_name()));
    let torrent = fs::read(torrent).context("no .torrent (run `swarmplay catalog build`)")?;
    let meta = Metainfo::parse(&torrent)?;
    ensure!(
        meta.matches(&data) && t.sha256.as_ref().is_none_or(|sha| *sha == sha256_hex(&data)),
        "the file has changed (run `swarmplay catalog build`)"
    );
    let same = t.infohash.as_ref().is_none_or(|i| *i == meta.infohash_hex());
    ensure!(same, "its .torrent is not the one in the catalog (run `swarmplay catalog build`)");
    Ok(Song { meta, path })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        build_catalog::build_catalog,
        dashboard::testing::{Project, m4a, track},
        files::{Access, write_json},
    };

    #[tokio::test]
    async fn seeds_only_songs_that_are_intact_and_not_blocked() {
        let p = Project::new();
        let cfg = &p.studio.cfg;
        fs::create_dir_all(&cfg.library_dir).unwrap();
        let mut tracks = Vec::new();
        for name in ["good", "changed", "lost", "blocked"] {
            let file = format!("catalog/audio/{name}.m4a");
            fs::write(p.path(&file), m4a(name)).unwrap();
            tracks.push(SeedTrack { file, ..track() });
        }
        SeedFile { version: 1, tracks }.write(&cfg.seed_json).unwrap();
        build_catalog(cfg).await.unwrap();
        fs::write(p.path("catalog/audio/changed.m4a"), m4a("CHANGED")).unwrap();
        fs::remove_file(p.path("catalog/audio/lost.m4a")).unwrap();
        write_json(&cfg.blocked_file, &[sha256_hex(m4a("blocked"))], Access::Normal).unwrap();

        let (library, problems) = load_library(cfg).unwrap();
        let names: Vec<_> = library.values().map(|s| s.meta.name.as_str()).collect();
        assert_eq!(names, ["good.m4a"]);
        assert!(problems[0].contains("changed.m4a: the file has changed"), "{problems:?}");
        assert!(problems[1].contains("lost.m4a: no audio file"));
        assert_eq!(problems.len(), 2);
    }
}
