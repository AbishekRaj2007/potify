//! What each stored format is called on disk and on the wire, and what a file's first bytes say it is.
//! The extension matters: static hosts and WebTorrent's stream pick the Content-Type from the file name.

use crate::types::AudioFormat;

impl AudioFormat {
    pub const ALL: [Self; 4] = [Self::Aac, Self::Mp3, Self::Flac, Self::Opus];

    /// The name used in the catalog.
    pub fn name(self) -> &'static str {
        match self {
            Self::Aac => "aac",
            Self::Mp3 => "mp3",
            Self::Flac => "flac",
            Self::Opus => "opus",
        }
    }

    pub fn from_name(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|f| f.name() == name)
    }

    pub fn ext(self) -> &'static str {
        match self {
            Self::Aac => "m4a",
            Self::Mp3 => "mp3",
            Self::Flac => "flac",
            Self::Opus => "ogg",
        }
    }

    pub fn mime(self) -> &'static str {
        match self {
            Self::Aac => "audio/mp4",
            Self::Mp3 => "audio/mpeg",
            Self::Flac => "audio/flac",
            Self::Opus => "audio/ogg",
        }
    }
}

/// The MIME type for a torrent's file name. The m4a type is the safe default for anything else.
pub fn mime_for_file_name(name: &str) -> &'static str {
    let ext = name.rsplit('.').next().unwrap_or_default().to_lowercase();
    AudioFormat::ALL.into_iter().find(|f| f.ext() == ext).unwrap_or(AudioFormat::Aac).mime()
}

/// What a file's first bytes say it is. WAV is listed so it can be refused: it is never a catalog format.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DetectedAudio {
    Known(AudioFormat),
    Wav,
}

/// How many leading bytes [`detect_audio`] needs.
pub const AUDIO_HEAD_BYTES: usize = 16;

/// The container a file really is, read from its first bytes. It never trusts the file name or the
/// declared format, which is how a WAV uploaded under a `.flac` name is caught.
pub fn detect_audio(head: &[u8]) -> Option<DetectedAudio> {
    use DetectedAudio::{Known, Wav};
    let at = |i: usize, s: &[u8]| head.get(i..).is_some_and(|h| h.starts_with(s));
    if at(0, b"fLaC") {
        return Some(Known(AudioFormat::Flac));
    }
    if at(0, b"OggS") {
        return Some(Known(AudioFormat::Opus));
    }
    if at(4, b"ftyp") {
        return Some(Known(AudioFormat::Aac));
    }
    if at(0, b"RIFF") && at(8, b"WAVE") {
        return Some(Wav);
    }
    if at(0, b"ID3") || is_mpeg_sync(head) {
        return Some(Known(AudioFormat::Mp3));
    }
    None
}

/// MPEG audio frames start with 11 set bits, with or without an ID3 tag before them.
pub(crate) fn is_mpeg_sync(head: &[u8]) -> bool {
    matches!(head, [0xff, b, ..] if b & 0xe0 == 0xe0)
}

/// The MIME type of audio bytes. Needed when a stored file comes back without a type: Chrome guesses the
/// format, but Safari refuses the file.
pub fn sniff_audio_mime(head: &[u8]) -> Option<&'static str> {
    match detect_audio(head) {
        Some(DetectedAudio::Known(f)) => Some(f.mime()),
        _ => None,
    }
}

/// Why a file must not be published as `declared`, or `None` if its bytes match.
pub fn format_mismatch(head: &[u8], declared: AudioFormat) -> Option<String> {
    let declared_name = declared.name();
    match detect_audio(head) {
        Some(DetectedAudio::Known(f)) if f == declared => None,
        None => {
            Some(format!("This file is not a recognised audio format (expected {declared_name})."))
        }
        Some(DetectedAudio::Wav) => Some(format!(
            "This file is WAV, not {declared_name}. Convert it to FLAC (lossless) before publishing."
        )),
        Some(DetectedAudio::Known(f)) => Some(format!(
            "This file is {}, but it is listed as {declared_name}. Publish it under its real format.",
            f.name()
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use AudioFormat::{Aac, Flac, Mp3};

    const WAV: &[u8] = b"RIFF\x24\0\0\0WAVEfmt ";
    const FLAC: &[u8] = b"fLaC\0\0\0\x22";
    const MP3: &[u8] = b"ID3\x03\0";

    #[test]
    fn maps_each_format_to_the_extension_and_mime_type_browsers_expect() {
        assert_eq!((Flac.ext(), Flac.mime()), ("flac", "audio/flac"));
        assert_eq!((Mp3.ext(), Mp3.mime()), ("mp3", "audio/mpeg"));
        assert_eq!((Aac.ext(), Aac.mime()), ("m4a", "audio/mp4"));
    }

    #[test]
    fn recognises_only_known_formats() {
        assert_eq!(AudioFormat::from_name("flac"), Some(Flac));
        for v in ["wav", "toString", "__proto__", ""] {
            assert_eq!(AudioFormat::from_name(v), None);
        }
    }

    #[test]
    fn finds_the_mime_type_from_a_torrent_file_name() {
        assert_eq!(mime_for_file_name("abc.flac"), "audio/flac");
        assert_eq!(mime_for_file_name("abc.MP3"), "audio/mpeg");
        assert_eq!(mime_for_file_name("abc.m4a"), "audio/mp4");
        assert_eq!(mime_for_file_name("no-extension"), "audio/mp4");
    }

    #[test]
    fn recognises_each_stored_format_from_its_first_bytes() {
        assert_eq!(sniff_audio_mime(FLAC), Some("audio/flac"));
        assert_eq!(sniff_audio_mime(b"OggS\0\x02"), Some("audio/ogg"));
        assert_eq!(sniff_audio_mime(b"\0\0\0\x20ftypM4A "), Some("audio/mp4"));
        assert_eq!(sniff_audio_mime(MP3), Some("audio/mpeg"));
        assert_eq!(sniff_audio_mime(&[0xff, 0xfb, 0x90, 0]), Some("audio/mpeg"));
    }

    #[test]
    fn returns_none_for_anything_else_including_empty_input() {
        for junk in [&b""[..], b"not audio at all", &[0xff, 0x10], &[0xff]] {
            assert_eq!(sniff_audio_mime(junk), None);
        }
    }

    #[test]
    fn recognises_wav_so_it_can_be_refused() {
        assert_eq!(detect_audio(WAV), Some(DetectedAudio::Wav));
        assert_eq!(sniff_audio_mime(WAV), None);
    }

    #[test]
    fn accepts_a_file_whose_bytes_match_its_declared_format() {
        assert_eq!(format_mismatch(FLAC, Flac), None);
        assert_eq!(format_mismatch(MP3, Mp3), None);
    }

    #[test]
    fn refuses_wav_listed_as_flac_and_other_mismatches() {
        assert!(format_mismatch(WAV, Flac).unwrap().contains("WAV, not flac"));
        assert!(format_mismatch(MP3, Flac).unwrap().contains("mp3, but it is listed as flac"));
        assert!(format_mismatch(b"<html>", Aac).unwrap().contains("not a recognised audio format"));
        assert!(format_mismatch(b"", Aac).is_some());
    }
}
