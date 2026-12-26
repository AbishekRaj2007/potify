//! Tags and covers from files built byte by byte, including truncated and hostile ones.

use proptest::prelude::*;
use swarmplay_core::tags::*;

fn cat(parts: &[&[u8]]) -> Vec<u8> {
    parts.concat()
}

fn be32(n: usize) -> [u8; 4] {
    (n as u32).to_be_bytes()
}

fn le32(n: usize) -> [u8; 4] {
    (n as u32).to_le_bytes()
}

fn synchsafe(n: usize) -> [u8; 4] {
    [21, 14, 7, 0].map(|s| (n >> s & 127) as u8)
}

fn tags(title: &str, artist: &str, album: &str) -> Tags {
    let some = |s: &str| (!s.is_empty()).then(|| s.to_owned());
    Tags { title: some(title), artist: some(artist), album: some(album) }
}

fn read(b: &[u8]) -> Tags {
    read_tags(b, &[])
}

// ---- builders ----

fn frame(id: &str, version: u8, body: &[u8]) -> Vec<u8> {
    let size = if version == 4 { synchsafe(body.len()) } else { be32(body.len()) };
    cat(&[id.as_bytes(), &size, &[0, 0], body])
}

fn id3(version: u8, frames: &[Vec<u8>]) -> Vec<u8> {
    let body = frames.concat();
    cat(&[b"ID3", &[version, 0, 0], &synchsafe(body.len() + 20), &body, &[0; 20]])
}

fn utf8_frame(id: &str, version: u8, text: &str) -> Vec<u8> {
    frame(id, version, &cat(&[&[3], text.as_bytes()]))
}

fn mp4_box(kind: &[u8], parts: &[&[u8]]) -> Vec<u8> {
    let body = cat(parts);
    cat(&[&be32(8 + body.len()), kind, &body])
}

fn item(kind: &[u8], value: &[u8]) -> Vec<u8> {
    mp4_box(kind, &[&mp4_box(b"data", &[&be32(1), &be32(0), value])])
}

fn ftyp() -> Vec<u8> {
    mp4_box(b"ftyp", &[b"M4A ", &be32(0)])
}

fn moov(items: &[Vec<u8>]) -> Vec<u8> {
    let ilst = mp4_box(b"ilst", &[&items.concat()]);
    mp4_box(b"moov", &[&mp4_box(b"udta", &[&mp4_box(b"meta", &[&be32(0), &ilst])])])
}

fn comments(entries: &[&str]) -> Vec<u8> {
    let entries: Vec<u8> =
        entries.iter().flat_map(|e| cat(&[&le32(e.len()), e.as_bytes()])).collect();
    let n = entries.iter().filter(|b| **b == b'=').count();
    cat(&[&le32(3), b"lib", &le32(n), &entries])
}

fn flac(blocks: &[(u8, &[u8])]) -> Vec<u8> {
    let mut out = b"fLaC".to_vec();
    for (i, (kind, body)) in blocks.iter().enumerate() {
        let last = if i + 1 == blocks.len() { 0x80 } else { 0 };
        out.extend(cat(&[&[kind | last], &be32(body.len())[1..], body]));
    }
    out
}

const PNG: &[u8] = b"\x89PNG\r\n\x1a\n12345678";
const JPG: &[u8] = b"\xff\xd8\xff\xe0\0\x10JFIF\0\x01....";

fn id3_with_picture(version: u8, image: &[u8]) -> Vec<u8> {
    let body = cat(&[&[0], b"image/png", &[0, 3], b"Front", &[0], image]);
    id3(version, &[frame("APIC", version, &body)])
}

// ---- tags ----

#[test]
fn reads_id3_text_in_every_encoding() {
    for v in [3, 4] {
        let f = [("TIT2", "Café Song"), ("TPE1", "Zoë"), ("TALB", "Álbum")];
        let f: Vec<_> = f.iter().map(|(id, t)| utf8_frame(id, v, t)).collect();
        assert_eq!(read(&id3(v, &f)), tags("Café Song", "Zoë", "Álbum"));
    }
    let utf16 = |bom: [u8; 2], unit: fn(u16) -> [u8; 2]| {
        let text: Vec<u8> = "Hé".encode_utf16().flat_map(unit).collect();
        read(&id3(3, &[frame("TIT2", 3, &cat(&[&[1], &bom, &text]))])).title
    };
    assert_eq!(utf16([0xff, 0xfe], u16::to_le_bytes).as_deref(), Some("Hé"));
    assert_eq!(utf16([0xfe, 0xff], u16::to_be_bytes).as_deref(), Some("Hé"));
    let latin1 = frame("TPE1", 3, b"\0Zo\xeb");
    assert_eq!(read(&id3(3, &[latin1])).artist.as_deref(), Some("Zoë"));
}

#[test]
fn reads_id3_version_2_with_its_short_frames() {
    let body = cat(&[b"TT2", &be32(4)[1..], b"\0Old"]);
    let file = cat(&[b"ID3", &[2, 0, 0], &synchsafe(body.len()), &body]);
    assert_eq!(read(&file).title.as_deref(), Some("Old"));
}

#[test]
fn joins_several_values_and_caps_long_text() {
    let two = utf8_frame("TPE1", 4, "One\0Two");
    assert_eq!(read(&id3(4, &[two])).artist.as_deref(), Some("One, Two"));
    let long = utf8_frame("TIT2", 3, &"x".repeat(5000));
    assert_eq!(read(&id3(3, &[long])).title.unwrap().len(), 300);
}

#[test]
fn reads_m4a_atoms_at_the_start_or_only_in_the_tail() {
    let m =
        moov(&[item(b"\xa9nam", b"Tune"), item(b"aART", b"Various"), item(b"\xa9ART", b"Band")]);
    assert_eq!(read(&cat(&[&ftyp(), &m])), tags("Tune", "Band", ""));
    let head = cat(&[&ftyp(), &[0; 100]]);
    let tail = cat(&[&[0; 7], &m]); // it starts in the middle of the audio data
    assert_eq!(read_tags(&head, &tail).title.as_deref(), Some("Tune"));
    let only_album_artist = moov(&[item(b"aART", b"Various")]);
    assert_eq!(read(&cat(&[&ftyp(), &only_album_artist])).artist.as_deref(), Some("Various"));
}

#[test]
fn reads_vorbis_comments_in_flac_and_ogg() {
    let c = comments(&["title=Lossless", "ARTIST=Someone", "Album=Disc"]);
    assert_eq!(read(&flac(&[(0, &[0; 34]), (4, &c)])), tags("Lossless", "Someone", "Disc"));
    let ogg = |marker: &[u8], c: &[&str]| read(&cat(&[b"OggS", &[0; 24], marker, &comments(c)]));
    assert_eq!(ogg(b"OpusTags", &["TITLE=Opus Song"]), tags("Opus Song", "", ""));
    assert_eq!(ogg(b"\x03vorbis", &["ALBUMARTIST=V Band"]), tags("", "V Band", ""));
}

#[test]
fn a_lying_file_yields_nothing() {
    let mut lying = id3(3, &[utf8_frame("TIT2", 3, "x")]);
    lying[14..18].copy_from_slice(&[0xff; 4]); // a frame far longer than the file
    let huge = cat(&[b"fLaC", &[4, 255, 255, 255], &[0xff; 4]]);
    let bad_box = cat(&[&ftyp(), &[0xff; 4], b"moov"]);
    for file in [&lying[..], &huge, &bad_box, b"", b"not audio at all"] {
        assert_eq!(read(file), Tags::default());
    }
}

#[test]
fn guesses_tags_from_the_file_name() {
    assert_eq!(tags_from_filename("Some Band - A Song.mp3"), tags("A Song", "Some Band", ""));
    assert_eq!(tags_from_filename("01 - Opening.flac"), tags("Opening", "", ""));
    assert_eq!(tags_from_filename("album/03. Third_Track.m4a"), tags("Third Track", "", ""));
    assert_eq!(tags_from_filename("plain.wav"), tags("plain", "", ""));
    assert_eq!(tags_from_filename("1999.mp3"), tags("1999", "", ""));
}

// ---- covers ----

#[test]
fn reads_covers_from_mp3_m4a_and_flac() {
    for v in [3, 4] {
        let file = id3_with_picture(v, PNG);
        let c = read_cover(&file, &[]).unwrap();
        assert_eq!(c.mime, "image/png");
        assert!(c.data.starts_with(PNG));
    }
    let m4a = cat(&[&ftyp(), &moov(&[item(b"covr", JPG)])]);
    assert_eq!(read_cover(&m4a, &[]), Some(CoverArt { mime: "image/jpeg", data: JPG }));
    let numbers = [&be32(1)[..], &be32(1), &be32(24), &be32(0)].concat();
    let pic = cat(&[&be32(3), &be32(9), b"image/png", &be32(0), &numbers, &be32(PNG.len()), PNG]);
    assert_eq!(read_cover(&flac(&[(6, &pic)]), &[]).unwrap().data, PNG);
}

#[test]
fn never_trusts_the_declared_type_or_an_oversize_picture() {
    let html = id3_with_picture(3, b"<html><script>alert(1)</script></html>");
    assert_eq!(read_cover(&html, &[]), None);
    let big = id3_with_picture(3, &cat(&[PNG, &vec![0; MAX_COVER_BYTES]]));
    assert_eq!(read_cover(&big, &[]), None);
    assert_eq!(read_cover(&id3(3, &[utf8_frame("TIT2", 3, "No art")]), &[]), None);
}

#[test]
fn says_why_a_song_has_no_cover() {
    let why = |b: &[u8]| cover_reason(b, &[]);
    assert_eq!(why(&id3_with_picture(3, PNG)), CoverReason::Found);
    for file in [&id3(3, &[])[..], b"fLaC\x80\0\0\0", b"\xff\xfb\x90\0\x01"] {
        assert_eq!(why(file), CoverReason::NoPicture);
    }
    for file in [&b"OggS\0\x02 more"[..], b"RIFF....WAVEfmt ", b""] {
        assert_eq!(why(file), CoverReason::UnsupportedFormat);
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2000))]

    /// Untrusted input: any bytes after a valid signature must be survived.
    #[test]
    fn never_panics_on_damaged_files(
        start in prop::sample::select(vec![&b"ID3\x03\0\0"[..], b"ID3\x04\0\x40", b"\0\0\0\x14ftyp", b"fLaC", b"OggS..OpusTags"]),
        noise in prop::collection::vec(any::<u8>(), 0..400),
    ) {
        let file = cat(&[start, &noise]);
        read_tags(&file, &noise);
        cover_reason(&file, &noise);
    }

    #[test]
    fn never_panics_on_truncated_or_flipped_real_files(which in 0..3usize, cut in any::<prop::sample::Index>(), flip in any::<u8>()) {
        let mut file = match which {
            0 => id3_with_picture(4, PNG),
            1 => cat(&[&ftyp(), &moov(&[item(b"\xa9nam", b"Tune"), item(b"covr", JPG)])]),
            _ => flac(&[(4, &comments(&["TITLE=x"]))]),
        };
        let at = cut.index(file.len());
        read_tags(&file[..at], &[]);
        cover_reason(&file[..at], &[]);
        file[at] = flip;
        read_tags(&file, &[]);
        cover_reason(&file, &[]);
    }
}
