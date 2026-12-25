//! How long a song is.

use std::{io::Write, path::Path, process::Stdio};

use anyhow::{Context, Result, ensure};

/// Read from the header for FLAC, and asked of ffprobe for everything else.
pub async fn duration_s(ffprobe: &Path, data: &[u8]) -> Result<f64> {
    match flac_duration_s(data) {
        Some(s) => Ok(s),
        None => probe_duration(ffprobe, data).await,
    }
}

/// Length of a FLAC file from its first block (26 bytes): a sample rate of 20 bits, and a sample count of 36.
fn flac_duration_s(head: &[u8]) -> Option<f64> {
    if !head.starts_with(b"fLaC") {
        return None;
    }
    let field = u64::from_be_bytes(head.get(18..26)?.try_into().ok()?);
    let (rate, samples) = (field >> 44, field & 0xf_ffff_ffff);
    (rate > 0 && samples > 0).then(|| samples as f64 / rate as f64)
}

/// Ask ffprobe. It needs a real file, because the index of an M4A can be at its end.
async fn probe_duration(ffprobe: &Path, data: &[u8]) -> Result<f64> {
    let mut file = tempfile::NamedTempFile::new()?;
    file.write_all(data)?;
    let out = tokio::process::Command::new(ffprobe)
        .args(["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1"])
        .arg(file.path())
        .stdin(Stdio::null())
        .kill_on_drop(true)
        .output()
        .await
        .context("ffprobe could not start (is ffmpeg installed?)")?;
    let seconds: f64 = String::from_utf8_lossy(&out.stdout).trim().parse()?;
    ensure!(seconds > 0.0, "ffprobe found no length");
    Ok(seconds)
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    #[test]
    fn reads_the_length_of_a_flac_file() {
        let mut head = [&b"fLaC"[..], &[0; 14]].concat();
        // 44100 Hz (20 bits), stereo and 16 bits per sample (8 bits), then 441000 samples (36 bits).
        head.extend(((44_100u64 << 44) | (0x2f << 36) | 441_000).to_be_bytes());
        assert_eq!(flac_duration_s(&head), Some(10.0));
        assert_eq!(flac_duration_s(&head[..20]), None);
        assert_eq!(flac_duration_s(b"ID3"), None);
    }

    #[tokio::test]
    async fn reads_the_length_of_other_formats_with_ffprobe() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("t.mp3");
        let made = tokio::process::Command::new("ffmpeg")
            .args(["-v", "error", "-f", "lavfi", "-i", "sine=d=3"])
            .arg(&file)
            .status();
        if !made.await.is_ok_and(|s| s.success()) {
            eprintln!("skipped: ffmpeg is not installed");
            return;
        }
        let seconds = probe_duration(Path::new("ffprobe"), &fs::read(file).unwrap()).await.unwrap();
        assert!((seconds - 3.0).abs() < 0.2, "{seconds}");
        assert!(probe_duration(Path::new("ffprobe"), b"junk").await.is_err());
    }
}
