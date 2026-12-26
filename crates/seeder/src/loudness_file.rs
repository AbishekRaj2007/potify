//! Measure a song's loudness on the publisher's machine. ffmpeg decodes it to float samples on its standard
//! output and the core's streaming meter does the math as they arrive, so a long FLAC never sits in memory.
//!
//! ffmpeg is optional. Without it the song is not measured and plays as loud as it is.

use std::{path::Path, process::Stdio};

use anyhow::{Context, Result, bail};
use swarmplay_core::loudness::{LoudnessMeter, catalog_loudness, deinterleave};
use tokio::{
    io::{AsyncRead, AsyncReadExt},
    process::Command,
};

const RATE: u32 = 48_000;
const CHANNELS: usize = 2;

/// Loudness of raw stereo `f32` samples at 48 kHz, rounded for the catalog. `None` for silence.
async fn measure(mut pcm: impl AsyncRead + Unpin) -> std::io::Result<Option<f64>> {
    let mut meter = LoudnessMeter::new(RATE, CHANNELS);
    let mut buffer = Vec::with_capacity(128 * 1024);
    while pcm.read_buf(&mut buffer).await? > 0 {
        let (channels, rest) = deinterleave(&buffer, CHANNELS);
        meter.push(&channels);
        // A chunk can end inside a sample: keep that part for the next one.
        let used = buffer.len() - rest.len();
        buffer.drain(..used);
    }
    Ok(catalog_loudness(meter.value()))
}

/// Integrated loudness of a file in LUFS. It never fails: when it cannot be measured, it says why and
/// returns `None`, which only means that the song is not turned down.
pub async fn measure_file_loudness(ffmpeg: &Path, song: &Path) -> Option<f64> {
    match run_ffmpeg(ffmpeg, song).await {
        Ok(lufs) => lufs,
        Err(e) => {
            eprintln!("loudness: skipped {}: {e:#}", song.display());
            None
        }
    }
}

async fn run_ffmpeg(ffmpeg: &Path, song: &Path) -> Result<Option<f64>> {
    let mut child = Command::new(ffmpeg)
        .args(["-v", "error", "-nostdin", "-i"])
        .arg(song)
        .args(["-f", "f32le", "-ac", &CHANNELS.to_string(), "-ar", &RATE.to_string(), "-"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .context("ffmpeg could not start (is it installed?)")?;
    let stdout = child.stdout.take().context("no output from ffmpeg")?;
    let mut stderr = child.stderr.take().context("no error output from ffmpeg")?;
    let mut problem = Vec::new();
    // Read both at once: ffmpeg would stop if one of its pipes were full.
    let (lufs, _) = tokio::join!(measure(stdout), stderr.read_to_end(&mut problem));
    if !child.wait().await?.success() {
        let problem = String::from_utf8_lossy(&problem);
        bail!(
            "ffmpeg could not decode it: {}",
            problem.trim().chars().take(200).collect::<String>()
        );
    }
    Ok(lufs?)
}

#[cfg(test)]
mod tests {
    use std::f64::consts::PI;

    use super::*;

    /// A stereo 1 kHz tone as `ffmpeg -f f32le` would write it.
    fn tone(peak_dbfs: f64, seconds: u32) -> Vec<u8> {
        let a = 10f64.powf(peak_dbfs / 20.0);
        let sample =
            |i: u32| (a * (2.0 * PI * 1000.0 * f64::from(i) / f64::from(RATE)).sin()) as f32;
        (0..RATE * seconds).flat_map(|i| [sample(i).to_le_bytes(); 2]).flatten().collect()
    }

    #[tokio::test]
    async fn measures_a_stream_even_when_chunks_split_a_sample() {
        let pcm = tone(-23.0, 5);
        let (mut tx, rx) = tokio::io::duplex(65_537);
        let send = async {
            for chunk in pcm.chunks(10_007) {
                tokio::io::AsyncWriteExt::write_all(&mut tx, chunk).await.unwrap();
            }
            drop(tx);
        };
        let (lufs, ()) = tokio::join!(measure(rx), send);
        assert_eq!(lufs.unwrap(), Some(-23.0));
    }

    #[tokio::test]
    async fn silence_has_no_loudness() {
        assert_eq!(measure(&vec![0; 800_000][..]).await.unwrap(), None);
    }

    #[tokio::test]
    async fn a_missing_ffmpeg_only_skips_the_measurement() {
        assert_eq!(measure_file_loudness(Path::new("/no/such/ffmpeg"), Path::new("x")).await, None);
    }

    #[tokio::test]
    async fn measures_a_real_file_through_ffmpeg() {
        let dir = tempfile::tempdir().unwrap();
        let (wav, junk) = (dir.path().join("tone.wav"), dir.path().join("junk.m4a"));
        // The EBU reference tone reads -23 LUFS.
        let source = "aevalsrc=0.0707946*sin(2*PI*1000*t)|0.0707946*sin(2*PI*1000*t):s=44100:d=4";
        let mut ffmpeg = Command::new("ffmpeg");
        let made = ffmpeg.args(["-v", "error", "-f", "lavfi", "-i", source]).arg(&wav);
        if !made.status().await.is_ok_and(|s| s.success()) {
            eprintln!("skipped: ffmpeg is not installed");
            return;
        }
        let lufs = measure_file_loudness(Path::new("ffmpeg"), &wav).await.unwrap();
        assert!((lufs + 23.0).abs() < 0.5, "{lufs}");
        std::fs::write(&junk, "not audio").unwrap();
        assert_eq!(measure_file_loudness(Path::new("ffmpeg"), &junk).await, None);
    }
}
