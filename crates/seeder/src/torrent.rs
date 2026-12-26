//! `.torrent` files: bencoding, one file per torrent, BEP-19 web seeds.

use std::collections::BTreeMap;

use anyhow::{Context, Result, bail, ensure};
use sha1::{Digest, Sha1};
use swarmplay_core::hash::to_hex;

/// 64 KiB pieces: a first playable range arrives soon, and a corrupted piece costs little to fetch again.
/// The price is a slightly bigger `.torrent` (a few KB for a song).
pub const PIECE_LENGTH: usize = 64 * 1024;

pub fn sha1(data: &[u8]) -> [u8; 20] {
    Sha1::digest(data).into()
}

// ---- bencoding ----

#[derive(Debug, Clone, PartialEq)]
pub enum Bencode<'a> {
    Int(i64),
    Bytes(&'a [u8]),
    List(Vec<Bencode<'a>>),
    /// Values with their own encoded bytes, because the infohash covers those of `info`.
    Dict(BTreeMap<&'a [u8], (Bencode<'a>, &'a [u8])>),
}

impl<'a> Bencode<'a> {
    /// Decode one value. Returns it with the bytes after it.
    pub fn decode(b: &'a [u8]) -> Result<(Self, &'a [u8])> {
        Self::decode_at(b, 0)
    }

    fn decode_at(b: &'a [u8], depth: usize) -> Result<(Self, &'a [u8])> {
        ensure!(depth < 20, "bencoding is nested too deeply");
        match b.first() {
            Some(b'i') => {
                let (digits, rest) = split_at_byte(&b[1..], b'e')?;
                Ok((Self::Int(digits.parse()?), rest))
            }
            Some(b'l') => {
                let (mut out, mut rest) = (Vec::new(), &b[1..]);
                while rest.first() != Some(&b'e') {
                    let (item, after) = Self::decode_at(rest, depth + 1)?;
                    out.push(item);
                    rest = after;
                }
                Ok((Self::List(out), &rest[1..]))
            }
            Some(b'd') => {
                let (mut out, mut rest) = (BTreeMap::new(), &b[1..]);
                while rest.first() != Some(&b'e') {
                    let (Self::Bytes(key), after) = Self::decode_at(rest, depth + 1)? else {
                        bail!("a bencoded key must be a string");
                    };
                    let (value, next) = Self::decode_at(after, depth + 1)?;
                    out.insert(key, (value, &after[..after.len() - next.len()]));
                    rest = next;
                }
                Ok((Self::Dict(out), &rest[1..]))
            }
            Some(b'0'..=b'9') => {
                let (len, rest) = split_at_byte(b, b':')?;
                let len: usize = len.parse()?;
                let bytes = rest.get(..len).context("a bencoded string is cut off")?;
                Ok((Self::Bytes(bytes), &rest[len..]))
            }
            _ => bail!("not bencoded data"),
        }
    }

    pub fn get(&self, key: &str) -> Option<&Self> {
        match self {
            Self::Dict(d) => d.get(key.as_bytes()).map(|(v, _)| v),
            _ => None,
        }
    }

    pub fn as_int(&self) -> Option<i64> {
        if let Self::Int(n) = self { Some(*n) } else { None }
    }

    pub fn as_bytes(&self) -> Option<&'a [u8]> {
        if let Self::Bytes(b) = self { Some(b) } else { None }
    }

    /// The strings of a list, or of one string.
    fn strings(&self) -> Vec<String> {
        match self {
            Self::Bytes(b) => vec![String::from_utf8_lossy(b).into_owned()],
            Self::List(items) => items.iter().flat_map(Self::strings).collect(),
            _ => Vec::new(),
        }
    }
}

fn split_at_byte(b: &[u8], end: u8) -> Result<(&str, &[u8])> {
    let at = b.iter().position(|c| *c == end).context("bencoded data is cut off")?;
    Ok((std::str::from_utf8(&b[..at])?, &b[at + 1..]))
}

/// Appends bencoded values. Dictionary keys must be written in sorted order.
#[derive(Default)]
struct Encoder(Vec<u8>);

impl Encoder {
    fn raw(&mut self, b: &[u8]) -> &mut Self {
        self.0.extend_from_slice(b);
        self
    }

    fn bytes(&mut self, b: &[u8]) -> &mut Self {
        self.raw(format!("{}:", b.len()).as_bytes()).raw(b)
    }

    fn str(&mut self, s: &str) -> &mut Self {
        self.bytes(s.as_bytes())
    }

    fn int(&mut self, n: u64) -> &mut Self {
        self.raw(format!("i{n}e").as_bytes())
    }
}

// ---- metainfo ----

/// Build a single-file torrent. `web_seeds` (primary first) are outside the info dictionary, so they do not
/// change the infohash.
///
/// The creation date is fixed at 0, so the same input always gives the same file. The TypeScript tool means
/// to do this too, but its library takes 0 for "not set" and writes the current time.
pub fn make_torrent(name: &str, data: &[u8], trackers: &[String], web_seeds: &[String]) -> Vec<u8> {
    encode(name, data, trackers, web_seeds, 0)
}

fn encode(
    name: &str,
    data: &[u8],
    trackers: &[String],
    web_seeds: &[String],
    date: u64,
) -> Vec<u8> {
    let mut e = Encoder::default();
    e.raw(b"d");
    if let Some(first) = trackers.first() {
        e.str("announce").str(first).str("announce-list").raw(b"l");
        for t in trackers {
            e.raw(b"l").str(t).raw(b"e");
        }
        e.raw(b"e");
    }
    e.str("created by").str("swarmplay");
    e.str("creation date").int(date);
    e.str("encoding").str("UTF-8");
    let pieces: Vec<u8> = data.chunks(PIECE_LENGTH).flat_map(sha1).collect();
    e.str("info").raw(b"d");
    e.str("length").int(data.len() as u64);
    e.str("name").str(name);
    e.str("piece length").int(PIECE_LENGTH as u64);
    e.str("pieces").bytes(&pieces);
    e.raw(b"e").str("url-list").raw(b"l");
    for u in web_seeds {
        e.str(u);
    }
    e.raw(b"ee");
    e.0
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Metainfo {
    pub infohash: [u8; 20],
    pub name: String,
    pub length: u64,
    pub piece_length: u32,
    pub pieces: Vec<[u8; 20]>,
    pub trackers: Vec<String>,
    pub web_seeds: Vec<String>,
    /// The bencoded info dictionary, which peers may ask for (BEP 9).
    pub info: Vec<u8>,
}

impl Metainfo {
    pub fn parse(torrent: &[u8]) -> Result<Self> {
        let (root, _) = Bencode::decode(torrent).context("not a .torrent file")?;
        let Bencode::Dict(dict) = &root else { bail!("not a .torrent file") };
        let (info, raw) = dict.get(&b"info"[..]).context("the .torrent has no info")?;
        let field = |k: &str| info.get(k).with_context(|| format!("the .torrent has no \"{k}\""));
        ensure!(info.get("files").is_none(), "only single-file torrents are supported");
        let length = field("length")?.as_int().and_then(|n| u64::try_from(n).ok());
        let piece_length = field("piece length")?.as_int().and_then(|n| u32::try_from(n).ok());
        let (length, piece_length) =
            (length.context("bad length")?, piece_length.context("bad piece length")?);
        let pieces = field("pieces")?.as_bytes().context("bad pieces")?;
        let (pieces, extra) = pieces.as_chunks::<20>();
        ensure!(piece_length > 0 && extra.is_empty(), "bad pieces");
        ensure!(length.div_ceil(piece_length.into()) == pieces.len() as u64, "bad piece count");
        let mut trackers = root.get("announce-list").map(Bencode::strings).unwrap_or_default();
        if trackers.is_empty() {
            trackers = root.get("announce").map(Bencode::strings).unwrap_or_default();
        }
        Ok(Self {
            infohash: sha1(raw),
            name: String::from_utf8_lossy(field("name")?.as_bytes().context("bad name")?).into(),
            length,
            piece_length,
            pieces: pieces.to_vec(),
            trackers,
            web_seeds: root.get("url-list").map(Bencode::strings).unwrap_or_default(),
            info: raw.to_vec(),
        })
    }

    pub fn infohash_hex(&self) -> String {
        to_hex(&self.infohash)
    }

    /// Whether these are exactly the bytes the torrent describes.
    pub fn matches(&self, data: &[u8]) -> bool {
        data.len() as u64 == self.length
            && data.chunks(self.piece_length as usize).map(sha1).eq(self.pieces.iter().copied())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Made by `create-torrent` through the TypeScript tool, from the bytes of [`song`].
    const FROM_TYPESCRIPT: &[u8] = include_bytes!("../tests/fixtures/song.torrent");
    const WITHOUT_LINKS: &[u8] = include_bytes!("../tests/fixtures/bare.torrent");
    const NAME: &str = "Song é.m4a";

    fn song() -> Vec<u8> {
        (0..150_000u32).map(|i| (i * 7 + (i >> 8)) as u8).collect()
    }

    fn links() -> (Vec<String>, Vec<String>) {
        let list = |l: [&str; 2]| l.map(String::from).to_vec();
        let web = list(["http://localhost:3100/audio/Song%20é.m4a", "https://b.example/s"]);
        (list(["ws://localhost:8000", "wss://t.example"]), web)
    }

    fn date(torrent: &[u8]) -> u64 {
        let (t, _) = Bencode::decode(torrent).unwrap();
        t.get("creation date").unwrap().as_int().unwrap() as u64
    }

    #[test]
    fn writes_the_same_bytes_as_the_typescript_tool_except_for_the_date() {
        let (trackers, web) = links();
        let at = date(FROM_TYPESCRIPT);
        assert_eq!(encode(NAME, &song(), &trackers, &web, at), FROM_TYPESCRIPT);
        assert_eq!(encode(NAME, &song(), &[], &[], date(WITHOUT_LINKS)), WITHOUT_LINKS);
        assert_eq!(date(&make_torrent(NAME, &song(), &trackers, &web)), 0);
    }

    #[test]
    fn reads_a_torrent_back_and_checks_the_file_against_it() {
        let m = Metainfo::parse(FROM_TYPESCRIPT).unwrap();
        let (trackers, web) = links();
        assert_eq!((m.name.as_str(), m.length, m.pieces.len()), (NAME, 150_000, 3));
        assert_eq!((&m.trackers, &m.web_seeds), (&trackers, &web));
        let mut data = song();
        assert!(m.matches(&data));
        data[70_000] ^= 1;
        assert!(!m.matches(&data) && !m.matches(&data[1..]));
    }

    #[test]
    fn links_do_not_change_the_infohash_but_the_name_does() {
        let hash = |name: &str, links: &[String]| {
            Metainfo::parse(&make_torrent(name, &song(), links, links)).unwrap().infohash_hex()
        };
        assert_eq!(hash(NAME, &[]), hash(NAME, &links().1));
        assert_eq!(hash(NAME, &[]), Metainfo::parse(FROM_TYPESCRIPT).unwrap().infohash_hex());
        assert_ne!(hash(NAME, &[]), hash("other.m4a", &[]));
    }

    #[test]
    fn refuses_damaged_files_without_panicking() {
        for cut in 0..FROM_TYPESCRIPT.len() {
            assert!(Metainfo::parse(&FROM_TYPESCRIPT[..cut]).is_err());
        }
        let nested = [b"l".repeat(5000), b"e".repeat(5000)].concat();
        for junk in [&nested[..], b"", b"i5e", b"d4:infode", b"99999999999999999999:x", b"d1:ai1ee"]
        {
            assert!(Metainfo::parse(junk).is_err());
        }
    }
}
