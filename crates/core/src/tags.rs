//! Title, artist, album and cover art from an audio file's own tags: ID3v2 (MP3), iTunes atoms (M4A) and
//! Vorbis comments (FLAC, Ogg Vorbis, Opus).
//!
//! The file is untrusted input. Every length is checked, and a malformed tag only yields fewer fields.
//!
//! The TypeScript core has two readers, one for the web app (`tags.ts`) and one for the dashboard
//! (`audio-tags.ts`). This is one reader with the dashboard's rules that also finds an M4A index at the end
//! of a file, as the web app's does.

use encoding_rs::{Encoding, UTF_8, UTF_16BE, UTF_16LE, WINDOWS_1252};
use serde::Serialize;

use crate::{
    audio_format::{DetectedAudio, detect_audio},
    js,
    licenses::clean_text,
};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Tags {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artist: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub album: Option<String>,
}

/// How much of the start of a file is worth reading for its tags.
pub const MAX_TAG_READ_BYTES: usize = 2 * 1024 * 1024;
const MAX_TEXT: usize = 300;

/// Several values in one field are separated by NUL: show them as "A, B".
fn clean(s: &str) -> Option<String> {
    let parts: Vec<String> = s.split('\0').map(clean_text).filter(|p| !p.is_empty()).collect();
    let text = parts.join(", ");
    (!text.is_empty()).then(|| js::utf16_prefix(&text, MAX_TEXT).to_owned())
}

fn decode(encoding: &'static Encoding, bytes: &[u8]) -> Option<String> {
    clean(&encoding.decode_with_bom_removal(bytes).0)
}

fn be(b: &[u8], at: usize, len: usize) -> Option<usize> {
    Some(b.get(at..at + len)?.iter().fold(0, |n, x| n << 8 | usize::from(*x)))
}

fn le32(b: &[u8], at: usize) -> Option<usize> {
    let bytes = b.get(at..)?.first_chunk::<4>()?;
    Some(u32::from_le_bytes(*bytes) as usize)
}

/// A 28-bit number stored in the low 7 bits of 4 bytes.
fn synchsafe(b: &[u8], at: usize) -> Option<usize> {
    Some(b.get(at..at + 4)?.iter().fold(0, |n, x| n << 7 | usize::from(x & 0x7f)))
}

fn find(b: &[u8], needle: &[u8]) -> Option<usize> {
    b.windows(needle.len()).position(|w| w == needle)
}

// ---- ID3v2 (MP3) ----

/// The frames of an ID3v2.2, 2.3 or 2.4 tag as (id, body).
fn id3_frames(b: &[u8]) -> Vec<(&[u8], &[u8])> {
    let mut out = Vec::new();
    let (Some(&version), Some(&flags), Some(size)) = (b.get(3), b.get(5), synchsafe(b, 6)) else {
        return out;
    };
    if !(2..=4).contains(&version) {
        return out;
    }
    let b = &b[..b.len().min(10 + size)];
    let mut at = 10;
    if flags & 0x40 != 0 && version >= 3 {
        // Skip an extended header. Its size includes itself only in version 4.
        let size = if version == 4 { synchsafe(b, at) } else { be(b, at, 4).map(|n| n + 4) };
        at += size.unwrap_or(b.len());
    }
    let (id_len, header) = if version == 2 { (3, 6) } else { (4, 10) };
    while let Some(id) = b.get(at..at + id_len) {
        // Anything else is padding.
        if !id.iter().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit()) {
            break;
        }
        let size = match version {
            2 => be(b, at + 3, 3),
            4 => synchsafe(b, at + 4),
            _ => be(b, at + 4, 4),
        };
        let start = at + header;
        let body = size.filter(|n| *n > 0).and_then(|n| b.get(start..start + n));
        let Some(body) = body else { break };
        out.push((id, body));
        at = start + body.len();
    }
    out
}

fn id3_text(frame: &[u8]) -> Option<String> {
    let (&encoding, text) = frame.split_first()?;
    match (encoding, text) {
        (1 | 2, [0xfe, 0xff, ..]) => decode(UTF_16BE, text),
        (1 | 2, [0xff, 0xfe, ..]) | (1, _) => decode(UTF_16LE, text),
        (2, _) => decode(UTF_16BE, text),
        (3, _) => decode(UTF_8, text),
        _ => decode(WINDOWS_1252, text),
    }
}

fn read_id3(b: &[u8]) -> Tags {
    let mut out = Tags::default();
    for (id, body) in id3_frames(b) {
        let field = match id {
            b"TIT2" | b"TT2" => &mut out.title,
            b"TPE1" | b"TP1" => &mut out.artist,
            b"TALB" | b"TAL" => &mut out.album,
            _ => continue,
        };
        if field.is_none() {
            *field = id3_text(body);
        }
    }
    out
}

// ---- iTunes atoms (M4A) ----

/// The boxes directly inside `b` as (type, body). It stops at the first box that does not fit.
fn boxes(mut b: &[u8]) -> impl Iterator<Item = (&[u8], &[u8])> {
    std::iter::from_fn(move || {
        let (size, kind) = (be(b, 0, 4)?, b.get(4..8)?);
        let (size, header) = match size {
            0 => (b.len(), 8), // "to the end of the file"
            1 => (be(b, 8, 8)?, 16),
            n => (n, 8),
        };
        let body = b.get(header..size)?;
        b = &b[size..];
        Some((kind, body))
    })
}

/// The items of the first `ilst` box, wherever its parents are.
fn find_ilst(b: &[u8], depth: usize) -> Option<&[u8]> {
    if depth > 5 {
        return None;
    }
    boxes(b).find_map(|(kind, body)| match kind {
        b"ilst" => Some(body),
        b"moov" | b"udta" => find_ilst(body, depth + 1),
        // `meta` starts with 4 bytes of version and flags.
        b"meta" => find_ilst(body.get(4..)?, depth + 1),
        _ => None,
    })
}

/// The metadata items of an M4A as (type, data), from the start of the file or from its last bytes.
fn mp4_items<'a>(head: &'a [u8], tail: &'a [u8]) -> impl Iterator<Item = (&'a [u8], &'a [u8])> {
    let ilst = [head, tail].into_iter().find_map(|chunk| {
        // A tail may start in the middle of a box, so look for the index by name too.
        let by_name = || find_ilst(&chunk[find(chunk, b"moov")?.checked_sub(4)?..], 0);
        find_ilst(chunk, 0).or_else(by_name)
    });
    boxes(ilst.unwrap_or_default()).filter_map(|(kind, item)| {
        // Each item holds a `data` box: 4 bytes of type, 4 of locale, then the value.
        let (_, data) = boxes(item).find(|(k, _)| *k == b"data")?;
        Some((kind, data.get(8..)?))
    })
}

fn read_mp4(head: &[u8], tail: &[u8]) -> Tags {
    let mut out = Tags::default();
    let mut album_artist = None;
    for (kind, data) in mp4_items(head, tail) {
        let field = match kind {
            b"\xa9nam" => &mut out.title,
            b"\xa9ART" => &mut out.artist,
            b"\xa9alb" => &mut out.album,
            b"aART" => &mut album_artist,
            _ => continue,
        };
        if field.is_none() {
            *field = decode(UTF_8, data);
        }
    }
    out.artist = out.artist.or(album_artist);
    out
}

// ---- Vorbis comments (FLAC, Ogg) ----

fn vorbis_comments(b: &[u8]) -> Option<Tags> {
    let mut out = Tags::default();
    let mut album_artist = None;
    let mut at = 4 + le32(b, 0)?; // the vendor string
    let count = le32(b, at)?.min(1000);
    at += 4;
    for _ in 0..count {
        let Some(entry) = le32(b, at).and_then(|len| b.get(at + 4..at + 4 + len)) else { break };
        at += 4 + entry.len();
        let entry = String::from_utf8_lossy(entry);
        let Some((key, value)) = entry.split_once('=') else { continue };
        let field = match key.to_uppercase().as_str() {
            "TITLE" => &mut out.title,
            "ARTIST" => &mut out.artist,
            "ALBUM" => &mut out.album,
            "ALBUMARTIST" => &mut album_artist,
            _ => continue,
        };
        if field.is_none() {
            *field = clean(value);
        }
    }
    out.artist = out.artist.or(album_artist);
    Some(out)
}

/// The metadata blocks of a FLAC file as (type, body).
fn flac_blocks(b: &[u8]) -> impl Iterator<Item = (u8, &[u8])> {
    let mut at = Some(4);
    std::iter::from_fn(move || {
        let start = at?;
        let (header, len) = (*b.get(start)?, be(b, start + 1, 3)?);
        let last = header & 0x80 != 0;
        at = (!last).then_some(start + 4 + len);
        // A block cut off by the read window is still useful up to where it was cut.
        Some((header & 0x7f, b.get(start + 4..b.len().min(start + 4 + len))?))
    })
}

fn read_ogg(b: &[u8]) -> Option<Tags> {
    // The comments are on one of the first pages.
    let b = &b[..b.len().min(256 * 1024)];
    [&b"OpusTags"[..], b"\x03vorbis"]
        .into_iter()
        .find_map(|name| find(b, name).map(|at| at + name.len()))
        .and_then(|at| vorbis_comments(&b[at..]))
}

/// Tags from a file's first bytes and, for an M4A whose index is at the end, its last bytes (or `&[]`).
pub fn read_tags(head: &[u8], tail: &[u8]) -> Tags {
    match head {
        [b'I', b'D', b'3', ..] => read_id3(head),
        [_, _, _, _, b'f', b't', b'y', b'p', ..] => read_mp4(head, tail),
        [b'f', b'L', b'a', b'C', ..] => flac_blocks(head)
            .find(|(kind, _)| *kind == 4)
            .and_then(|(_, body)| vorbis_comments(body))
            .unwrap_or_default(),
        [b'O', b'g', b'g', b'S', ..] => read_ogg(head).unwrap_or_default(),
        _ => Tags::default(),
    }
}

/// Tags guessed from "Artist - Title.mp3", "01 - Title.mp3", "01. Title.mp3" or just the file name.
pub fn tags_from_filename(name: &str) -> Tags {
    let base = name.rsplit('/').next().unwrap_or(name);
    let base = match base.rsplit_once('.') {
        Some((stem, ext))
            if (2..=5).contains(&ext.len()) && ext.bytes().all(|b| b.is_ascii_alphanumeric()) =>
        {
            stem
        }
        _ => base,
    };
    let base = base.replace('_', " ");
    let is_number = |s: &str| (1..=3).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit());
    if let Some((first, rest)) = base.split_once(" - ") {
        // "01 - Title" is a track number and not an artist.
        let artist = if is_number(js::trim(first)) { None } else { clean(first) };
        return Tags { artist, title: clean(rest), album: None };
    }
    let digits = base.len() - base.trim_start_matches(|c: char| c.is_ascii_digit()).len();
    let (number, rest) = base.split_at(digits);
    let title = rest.trim_start_matches(|c| matches!(c, '.' | ')') || js::is_space(c));
    let numbered = is_number(number) && title.len() < rest.len();
    let title = if numbered { clean(title) } else { None };
    Tags { title: title.or_else(|| clean(&base)), ..Tags::default() }
}

// ---- cover art ----

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CoverArt<'a> {
    pub mime: &'static str,
    pub data: &'a [u8],
}

/// Bigger pictures are ignored: a thumbnail is all an app keeps.
pub const MAX_COVER_BYTES: usize = 3 * 1024 * 1024;

/// A picture, if the bytes really start like one. The tag's own "mime type" field is never trusted.
fn picture(data: &[u8]) -> Option<CoverArt<'_>> {
    let mime = match data {
        [0xff, 0xd8, 0xff, ..] => "image/jpeg",
        [0x89, b'P', b'N', b'G', ..] => "image/png",
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => "image/webp",
        _ => return None,
    };
    (data.len() <= MAX_COVER_BYTES).then_some(CoverArt { mime, data })
}

/// The picture in a FLAC PICTURE block: type, mime, description, 4 numbers, then the data.
fn flac_picture(b: &[u8]) -> Option<CoverArt<'_>> {
    let mut at = 4;
    at += 4 + be(b, at, 4)?;
    at += 4 + be(b, at, 4)?;
    at += 16;
    let len = be(b, at, 4)?;
    picture(b.get(at + 4..b.len().min(at + 4 + len))?)
}

/// The cover embedded in an MP3, M4A or FLAC. Ogg covers span several pages and are not read.
pub fn read_cover<'a>(head: &'a [u8], tail: &'a [u8]) -> Option<CoverArt<'a>> {
    match head {
        [b'I', b'D', b'3', ..] => {
            let (_, frame) =
                id3_frames(head).into_iter().find(|(id, _)| matches!(*id, b"APIC" | b"PIC"))?;
            // A type and a description come before the image, so look for its first bytes.
            (0..frame.len().min(600)).find_map(|i| picture(&frame[i..]))
        }
        [_, _, _, _, b'f', b't', b'y', b'p', ..] => {
            mp4_items(head, tail).filter(|(k, _)| *k == b"covr").find_map(|(_, d)| picture(d))
        }
        [b'f', b'L', b'a', b'C', ..] => {
            flac_blocks(head).filter(|(kind, _)| *kind == 6).find_map(|(_, b)| flac_picture(b))
        }
        _ => None,
    }
}

/// Why a song has a cover or not, so a missing one is never a mystery.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CoverReason {
    Found,
    /// A format we read, but the file has no picture inside.
    NoPicture,
    /// A format we do not read covers from (Ogg, WAV and unknown files).
    UnsupportedFormat,
}

pub fn cover_reason(head: &[u8], tail: &[u8]) -> CoverReason {
    use crate::types::AudioFormat::{Aac, Flac, Mp3};
    if read_cover(head, tail).is_some() {
        return CoverReason::Found;
    }
    match detect_audio(head) {
        Some(DetectedAudio::Known(Aac | Flac | Mp3)) => CoverReason::NoPicture,
        _ => CoverReason::UnsupportedFormat,
    }
}
