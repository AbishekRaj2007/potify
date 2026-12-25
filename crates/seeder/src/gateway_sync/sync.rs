//! `swarmplay catalog sync-gateway`. For each audio file in the bucket:
//!
//! - its SHA-256 is computed from one download, then remembered;
//! - if a song in `seed.json` has that hash, the song's web seed becomes the file's public link, and its
//!   `.torrent` is built again with that link (same infohash);
//! - a wrong stored content type is corrected in place (Safari refuses `audio/x-flac`);
//! - a file without a catalog entry is skipped until it is added with its license and source (rule 1).
//!
//! Then the catalog is signed again. A song is held in memory while it is worked on, one at a time.

use std::{
    collections::{BTreeMap, HashSet},
    fs,
    sync::Arc,
};

use anyhow::{Context, Result, bail, ensure};
use swarmplay_core::{
    audio_format::{AUDIO_HEAD_BYTES, sniff_audio_mime},
    gateway::{GatewayClient, GatewayConfig, GatewayObject, public_object_url},
    hash::sha256_hex,
    http::HttpClient,
    manifest::web_seed_urls,
    tags::{MAX_TAG_READ_BYTES, read_tags},
};

use super::{
    GatewaySyncConfig, Terms,
    download::{download, read_part, when_ready},
    duration::duration_s,
};
use crate::{
    catalog_sign::{read_blocked, sign_catalog},
    config::Config,
    dashboard::actions::{NewSong, format_of_file, new_track, unique_slug},
    files::{Access, read_json_if_there, write_file, write_json},
    seed_file::{SeedFile, SeedTrack},
    torrent::{Metainfo, make_torrent},
};

const DEFAULT_SITE: &str = "https://swarmplay.vercel.app";
/// Add one file of the bucket to the catalog.
#[derive(Debug, Clone, Default)]
pub struct AddRequest {
    pub key: String,
    pub terms: Terms,
    /// Read from the file's tags when not given.
    pub title: Option<String>,
    pub artist: Option<String>,
}

#[derive(Default)]
pub struct SyncOptions {
    /// Report only.
    pub dry_run: bool,
    pub add: Option<AddRequest>,
    /// Terms for every other new file.
    pub auto_add: Option<Terms>,
    /// Print changes only.
    pub quiet: bool,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct SyncResult {
    pub changed: bool,
    /// Titles of the new songs.
    pub added: Vec<String>,
    /// Files that are not served, with the reason.
    pub skipped: Vec<String>,
}

pub async fn run_sync(
    cfg: &Config,
    gateway: &GatewaySyncConfig,
    http: Arc<dyn HttpClient>,
    opts: &SyncOptions,
) -> Result<SyncResult> {
    let client_config = GatewayConfig {
        base_url: gateway.base_url.clone(),
        key_id: gateway.access_key_id.clone(),
        secret: gateway.secret_access_key.clone(),
    };
    let client = GatewayClient::new(client_config, http.clone());
    let blocked = read_blocked(cfg)?.into_iter().collect();
    let hashes = read_json_if_there(&cfg.gateway_hashes_file)?.unwrap_or_default();
    let seed = SeedFile::read_or_new(&cfg.seed_json)?;
    let result = SyncResult::default();
    let mut sync = Sync { cfg, gateway, http, client, opts, blocked, hashes, seed, result };
    sync.run().await?;
    Ok(sync.result)
}

struct Sync<'a> {
    cfg: &'a Config,
    gateway: &'a GatewaySyncConfig,
    http: Arc<dyn HttpClient>,
    client: GatewayClient,
    opts: &'a SyncOptions,
    blocked: HashSet<String>,
    /// SHA-256 by name, size and ETag: the same three mean the same bytes.
    hashes: BTreeMap<String, String>,
    seed: SeedFile,
    result: SyncResult,
}

fn cache_key(o: &GatewayObject, etag: &str) -> String {
    format!("{}|{}|{etag}", o.key, o.size)
}

impl Sync<'_> {
    fn say(&self, text: &str) {
        if !self.opts.quiet {
            println!("{text}");
        }
    }

    async fn run(&mut self) -> Result<()> {
        let mut objects = when_ready(|| self.client.list_objects(&self.gateway.bucket)).await?;
        objects.retain(|o| format_of_file(&o.key).is_some());
        if let Some(add) = &self.opts.add {
            let bucket = &self.gateway.bucket;
            let found = objects.iter().any(|o| o.key == add.key);
            ensure!(found, "\"{}\" is not in bucket \"{bucket}\".", add.key);
        }
        self.say(&format!("{} audio file(s) in \"{}\"\n", objects.len(), self.gateway.bucket));
        for o in &objects {
            self.sync_object(o).await?;
        }
        if self.result.changed {
            self.seed.write(&self.cfg.seed_json)?;
            sign_catalog(self.cfg)?;
            self.say("\nPublish it: commit and push apps/web/public/catalog/.");
        } else {
            self.say(if self.opts.dry_run {
                "\nDry run: nothing changed."
            } else {
                "\nNothing to change."
            });
        }
        Ok(())
    }

    async fn sync_object(&mut self, o: &GatewayObject) -> Result<()> {
        let mut data = None;
        let known = self.hashes.get(&cache_key(o, &o.etag)).cloned();
        let sha = match known {
            Some(sha) => sha,
            None => {
                let bytes = data.insert(download(&*self.http, self.gateway, o).await?);
                let sha = sha256_hex(bytes);
                self.remember(o, &o.etag, &sha)?;
                sha
            }
        };
        if self.blocked.contains(&sha) {
            // Rule 5: a blocked file is never served, whatever is in the bucket.
            self.say(&format!("- skipped (on the blocklist): {}", o.key));
            return Ok(());
        }
        let at = self.seed.tracks.iter().position(|t| t.sha256.as_ref() == Some(&sha));
        let at = match (at, self.request(&o.key)) {
            (Some(at), _) => at,
            (None, Some(request)) if !self.opts.dry_run => {
                let bytes = match data.take() {
                    Some(bytes) => bytes,
                    None => download(&*self.http, self.gateway, o).await?,
                };
                // One refused song, for example without an artist, must not stop the others.
                match self.add(o, &request, &sha, &bytes).await {
                    Ok(track) => self.seed.tracks.push(track),
                    Err(e) => {
                        self.say(&format!("! not added: {}: {e:#}", o.key));
                        self.result.skipped.push(format!("{}: {e:#}", o.key));
                        return Ok(());
                    }
                }
                data = Some(bytes);
                self.seed.tracks.len() - 1
            }
            _ => {
                self.say(&format!(
                    "- skipped (not in the catalog yet): {0}\n    add it: swarmplay catalog sync-gateway \
                     --add \"{0}\" --license <CC0|CC-BY-4.0|...> --source <https://...>   (or --own-work)",
                    o.key
                ));
                self.result.skipped.push(format!("{}: not in the catalog yet", o.key));
                return Ok(());
            }
        };
        let data = data.or_else(|| self.local_copy(&self.seed.tracks[at], o.size));
        self.fix_content_type(o, &sha, data.as_deref()).await?;
        self.serve(o, at, &sha, data).await
    }

    fn request(&self, key: &str) -> Option<AddRequest> {
        let asked = self.opts.add.clone().filter(|a| a.key == key);
        let auto =
            || Some(AddRequest { terms: self.opts.auto_add.clone()?, ..AddRequest::default() });
        asked.or_else(auto)
    }

    /// Saved right away: a song that is refused later is not downloaded again every minute.
    fn remember(&mut self, o: &GatewayObject, etag: &str, sha: &str) -> Result<()> {
        self.hashes.insert(cache_key(o, etag), sha.to_owned());
        write_json(&self.cfg.gateway_hashes_file, &self.hashes, Access::Private)
    }

    /// The song's own file, if it is there with the right size.
    fn local_copy(&self, t: &SeedTrack, size: u64) -> Option<Vec<u8>> {
        let path = self.cfg.repo_root.join(&t.file);
        let fits = path.metadata().is_ok_and(|m| m.len() == size);
        fits.then(|| fs::read(path).ok()).flatten()
    }

    /// The bytes decide the content type, not the label.
    async fn fix_content_type(
        &mut self,
        o: &GatewayObject,
        sha: &str,
        data: Option<&[u8]>,
    ) -> Result<()> {
        let head = match data {
            Some(data) => data[..data.len().min(AUDIO_HEAD_BYTES)].to_vec(),
            None => {
                read_part(&*self.http, self.gateway, o, 0, o.size.min(AUDIO_HEAD_BYTES as u64))
                    .await?
            }
        };
        let Some(mime) = sniff_audio_mime(&head).filter(|m| *m != o.content_type) else {
            return Ok(());
        };
        let change = format!("{}: {} -> {mime}", o.key, o.content_type);
        if self.opts.dry_run {
            self.say(&format!("  would relabel {change}"));
            return Ok(());
        }
        let etag = self.client.set_content_type(&self.gateway.bucket, &o.key, mime).await?;
        println!("  relabelled {change}");
        etag.map_or(Ok(()), |etag| self.remember(o, &etag, sha))
    }

    /// Point the song at the gateway, with a `.torrent` that has the link as its web seed.
    async fn serve(
        &mut self,
        o: &GatewayObject,
        at: usize,
        sha: &str,
        data: Option<Vec<u8>>,
    ) -> Result<()> {
        let url = public_object_url(&self.gateway.public_url, &self.gateway.bucket, &o.key);
        let ext = o.key.rsplit('.').next().unwrap_or_default().to_lowercase();
        let torrent_name = format!("{sha}.{ext}.torrent");
        let site = self.cfg.site_url.as_deref().unwrap_or(DEFAULT_SITE).trim_end_matches('/');
        let torrent_url = format!("{site}/catalog/torrents/{torrent_name}");
        let torrent_file = self.cfg.web_public().join("catalog/torrents").join(&torrent_name);

        let t = &self.seed.tracks[at];
        let done =
            t.web_seed_url.as_ref() == Some(&url) && t.torrent_url.as_ref() == Some(&torrent_url);
        if done && torrent_file.exists() {
            self.say(&format!("✓ {}: already served from the gateway", t.title));
            return Ok(());
        }
        let data = match data {
            Some(data) => data,
            None => download(&*self.http, self.gateway, o).await?,
        };
        // The infohash covers the file name, so the name stays the song's own, not the bucket's.
        let sources = web_seed_urls(Some(&url), &t.mirrors);
        let torrent = make_torrent(t.file_name(), &data, &self.cfg.trackers, &sources);
        let infohash = Metainfo::parse(&torrent)?.infohash_hex();
        if let Some(old) = t.infohash.as_ref().filter(|old| **old != infohash) {
            bail!("{}: infohash would change ({old} -> {infohash}); stopping.", t.title);
        }
        if self.opts.dry_run {
            self.say(&format!("  would serve {} from {url}", t.title));
            return Ok(());
        }
        write_file(&torrent_file, &torrent, Access::Normal)?;
        let t = &mut self.seed.tracks[at];
        t.infohash = Some(infohash);
        t.web_seed_url = Some(url);
        t.torrent_url = Some(torrent_url);
        self.result.changed = true;
        println!("✓ {}: now served from the gateway", t.title);
        Ok(())
    }

    /// A new catalog entry. A copy stays in the library, because building the `.torrent` again later needs
    /// the same name and bytes.
    async fn add(
        &mut self,
        o: &GatewayObject,
        a: &AddRequest,
        sha: &str,
        data: &[u8],
    ) -> Result<SeedTrack> {
        let head = &data[..data.len().min(MAX_TAG_READ_BYTES)];
        let tail = &data[data.len().saturating_sub(MAX_TAG_READ_BYTES).max(head.len())..];
        let tags = read_tags(head, tail);
        let duration = duration_s(&self.cfg.ffprobe, data)
            .await
            .with_context(|| format!("Could not read the duration of {}.", o.key))?;
        let name = o.key.rsplit('/').next().unwrap_or(&o.key);
        let title = name.rsplit_once('.').map_or(name, |(stem, _)| stem).to_owned();
        let (mut t, ext) = new_track(&NewSong {
            file_name: o.key.clone(),
            title: a.title.clone().or(tags.title).unwrap_or(title),
            artist: a.artist.clone().or(tags.artist).unwrap_or_default(),
            album: tags.album.unwrap_or_default(),
            duration_s: duration,
            bitrate_kbps: (o.size as f64 * 8.0 / duration / 1000.0).max(1.0),
            license: a.terms.license.clone(),
            license_url: a.terms.license_url.clone().unwrap_or_default(),
            source_url: a.terms.source.clone().unwrap_or_default(),
            own_work: a.terms.own_work,
        })?;
        t.slug = unique_slug(&self.seed, &t.slug);
        t.file = format!("catalog/audio/{}.{ext}", t.slug);
        t.sha256 = Some(sha.to_owned());
        t.size_bytes = Some(o.size);
        write_file(&self.cfg.repo_root.join(&t.file), data, Access::Normal)?;
        self.result.changed = true;
        self.result.added.push(t.title.clone());
        self.say(&format!("+ added to the catalog: {} ({})", t.title, t.license));
        Ok(t)
    }
}

#[cfg(test)]
mod tests;
