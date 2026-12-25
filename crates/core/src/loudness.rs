//! Integrated loudness of a song (ITU-R BS.1770-4 / EBU R128), in LUFS. The publisher measures it once, it
//! is signed into the catalog, and players turn loud songs down so one song does not blast after a quiet
//! one.
//!
//! The steps, as the standard defines them:
//! 1. K-weighting: a high shelf then a high-pass, approximating how loud we hear each frequency.
//! 2. Mean square over 400 ms blocks overlapping by 75%, summed over channels.
//! 3. Gating: drop blocks quieter than -70 LUFS (silence), then blocks more than 10 LU below the average of
//!    what is left (quiet passages), and average the rest.

use std::f64::consts::PI;

use crate::js;

pub const ABSOLUTE_GATE_LUFS: f64 = -70.0;
const RELATIVE_GATE_LU: f64 = 10.0;

/// The quietest and loudest values a catalog entry may carry. Anything else is a broken measurement.
pub const MIN_LOUDNESS_LUFS: f64 = -70.0;
pub const MAX_LOUDNESS_LUFS: f64 = 0.0;

/// What players aim for: a common target for music on phones and laptops.
pub const TARGET_LOUDNESS_LUFS: f64 = -16.0;

#[derive(Debug, Clone, Copy)]
pub struct Biquad {
    pub b0: f64,
    pub b1: f64,
    pub b2: f64,
    pub a1: f64,
    pub a2: f64,
}

/// The two K-weighting stages for any sample rate, derived from their analog prototypes. The standard lists
/// coefficients for 48 kHz only; these reproduce them there.
pub fn k_weighting(sample_rate: f64) -> [Biquad; 2] {
    // Stage 1: high shelf, about +4 dB above ~1.7 kHz.
    let (f0, gain_db, q) = (1681.974450955533, 3.999843853973347, 0.7071752369554196);
    let k = libm::tan(PI * f0 / sample_rate);
    let vh = libm::pow(10.0, gain_db / 20.0);
    let vb = libm::pow(vh, 0.4996667741545416);
    let a0 = 1.0 + k / q + k * k;
    let shelf = Biquad {
        b0: (vh + vb * k / q + k * k) / a0,
        b1: 2.0 * (k * k - vh) / a0,
        b2: (vh - vb * k / q + k * k) / a0,
        a1: 2.0 * (k * k - 1.0) / a0,
        a2: (1.0 - k / q + k * k) / a0,
    };
    // Stage 2: high-pass at ~38 Hz (the "RLB" curve).
    let (f1, q1) = (38.13547087602444, 0.5003270373238773);
    let k = libm::tan(PI * f1 / sample_rate);
    let a0 = 1.0 + k / q1 + k * k;
    let highpass = Biquad {
        b0: 1.0,
        b1: -2.0,
        b2: 1.0,
        a1: 2.0 * (k * k - 1.0) / a0,
        a2: (1.0 - k / q1 + k * k) / a0,
    };
    [shelf, highpass]
}

fn to_lufs(mean_square: f64) -> f64 {
    -0.691 + 10.0 * libm::log10(mean_square)
}

/// Filter memory of one channel (direct form I, both stages).
#[derive(Debug, Clone, Copy, Default)]
struct ChannelState {
    x1: f64,
    x2: f64,
    y1: f64,
    y2: f64,
    z1: f64,
    z2: f64,
}

impl ChannelState {
    /// Filter `samples` and return their K-weighted energy.
    fn energy(&mut self, samples: &[f32], [f, g]: [Biquad; 2]) -> f64 {
        let mut energy = 0.0;
        for &x in samples {
            let x = f64::from(x);
            let y = f.b0 * x + f.b1 * self.x1 + f.b2 * self.x2 - f.a1 * self.y1 - f.a2 * self.y2;
            (self.x2, self.x1) = (self.x1, x);
            let z = g.b0 * y + g.b1 * self.y1 + g.b2 * self.y2 - g.a1 * self.z1 - g.a2 * self.z2;
            (self.y2, self.y1) = (self.y1, y);
            (self.z2, self.z1) = (self.z1, z);
            energy += z * z;
        }
        energy
    }
}

/// Streaming meter: feed decoded audio in chunks of any size with [`push`](Self::push), then read
/// [`value`](Self::value). It keeps one number per 100 ms, so a whole song never sits in memory.
///
/// Four consecutive 100 ms segments make one 400 ms block, which gives the standard's 75% overlap. Only the
/// first two channels are used: surround channels would need their own weights.
#[derive(Debug, Clone)]
pub struct LoudnessMeter {
    filters: [Biquad; 2],
    step: usize,
    states: Vec<ChannelState>,
    /// Energy of completed segments, summed over channels.
    segments: Vec<f64>,
    /// Energy of the segment being filled, and how many samples per channel it has.
    partial: f64,
    filled: usize,
}

impl LoudnessMeter {
    pub fn new(sample_rate: u32, channels: usize) -> Self {
        Self {
            filters: k_weighting(f64::from(sample_rate)),
            step: (js::round(f64::from(sample_rate) / 10.0) as usize).max(1),
            states: vec![ChannelState::default(); channels.clamp(1, 2)],
            segments: Vec::new(),
            partial: 0.0,
            filled: 0,
        }
    }

    /// Add the next samples, one slice per channel. Extra channels are ignored.
    pub fn push<S: AsRef<[f32]>>(&mut self, channels: &[S]) {
        let used = &channels[..channels.len().min(self.states.len())];
        let Some(n) = used.iter().map(|c| c.as_ref().len()).min() else { return };
        let mut i = 0;
        while i < n {
            let take = (n - i).min(self.step - self.filled);
            for (samples, state) in used.iter().zip(&mut self.states) {
                self.partial += state.energy(&samples.as_ref()[i..i + take], self.filters);
            }
            self.filled += take;
            i += take;
            if self.filled == self.step {
                self.segments.push(self.partial);
                (self.partial, self.filled) = (0.0, 0);
            }
        }
    }

    /// Integrated loudness so far. `None` for less than one 400 ms block, or for silence.
    pub fn value(&self) -> Option<f64> {
        let mean = |xs: &[f64]| xs.iter().sum::<f64>() / xs.len() as f64;
        let blocks: Vec<f64> = self
            .segments
            .windows(4)
            .map(|w| (w[0] + w[1] + w[2] + w[3]) / (4 * self.step) as f64)
            .filter(|p| *p > 0.0 && to_lufs(*p) > ABSOLUTE_GATE_LUFS)
            .collect();
        if blocks.is_empty() {
            return None;
        }
        let gate = to_lufs(mean(&blocks)) - RELATIVE_GATE_LU;
        let kept: Vec<f64> = blocks.iter().copied().filter(|p| to_lufs(*p) > gate).collect();
        Some(to_lufs(mean(if kept.is_empty() { &blocks } else { &kept })))
    }
}

/// Integrated loudness of decoded audio in memory, samples in [-1, 1].
pub fn integrated_loudness<S: AsRef<[f32]>>(channels: &[S], sample_rate: u32) -> Option<f64> {
    if sample_rate == 0 || channels.is_empty() {
        return None;
    }
    let mut meter = LoudnessMeter::new(sample_rate, channels.len());
    meter.push(channels);
    meter.value()
}

/// Split interleaved little-endian `f32` PCM (what `ffmpeg -f f32le` writes) into channels. The bytes of a
/// trailing partial frame are returned, so a streaming caller can put them before the next chunk.
pub fn deinterleave(bytes: &[u8], channels: usize) -> (Vec<Vec<f32>>, &[u8]) {
    let (samples, _) = bytes.as_chunks::<4>();
    let frames = samples.len() / channels;
    let mut out = vec![Vec::with_capacity(frames); channels];
    for frame in samples.chunks_exact(channels) {
        for (channel, sample) in out.iter_mut().zip(frame) {
            channel.push(f32::from_le_bytes(*sample));
        }
    }
    (out, &bytes[frames * channels * 4..])
}

/// Loudness as a catalog stores it: rounded to 0.1 LU and clamped to the allowed range.
pub fn catalog_loudness(lufs: Option<f64>) -> Option<f64> {
    let x = lufs.filter(|x| x.is_finite())?;
    Some(js::round(x.clamp(MIN_LOUDNESS_LUFS, MAX_LOUDNESS_LUFS) * 10.0) / 10.0)
}

/// The volume factor (0 to 1) that brings a song to `target`. Loud songs are turned down; quiet ones are
/// left alone, because an audio element's volume stops at 1. An unmeasured song plays at 1.
pub fn loudness_factor(lufs: Option<f64>, target: f64) -> f64 {
    match lufs {
        Some(x) if x.is_finite() => libm::pow(10.0, (target - x) / 20.0).min(1.0),
        _ => 1.0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: u32 = 48_000;

    /// A sine at `peak_dbfs` (peak level), `seconds` long.
    fn sine(freq: f64, peak_dbfs: f64, seconds: f64, rate: u32) -> Vec<f32> {
        let a = 10f64.powf(peak_dbfs / 20.0);
        let n = (seconds * f64::from(rate)).round() as usize;
        (0..n).map(|i| (a * (2.0 * PI * freq * i as f64 / f64::from(rate)).sin()) as f32).collect()
    }

    fn near(a: Option<f64>, b: f64, tolerance: f64) {
        let a = a.expect("a measurement");
        assert!((a - b).abs() < tolerance, "{a} is not within {tolerance} of {b}");
    }

    #[test]
    fn matches_the_coefficients_the_standard_lists_for_48_khz() {
        let [s, h] = k_weighting(48_000.0);
        for (got, want) in [
            (s.b0, 1.53512485958697),
            (s.b1, -2.69169618940638),
            (s.b2, 1.19839281085285),
            (s.a1, -1.69065929318241),
            (s.a2, 0.73248077421585),
            (h.a1, -1.99004745483398),
            (h.a2, 0.99007225036621),
        ] {
            assert!((got - want).abs() < 5e-9, "{got} vs {want}");
        }
    }

    #[test]
    fn reads_minus_23_for_the_ebu_reference_tone() {
        for rate in [48_000, 44_100] {
            let s = sine(1000.0, -23.0, 10.0, rate);
            near(integrated_loudness(&[&s, &s], rate), -23.0, 0.05);
        }
    }

    #[test]
    fn reads_one_channel_3_db_quieter_than_the_same_tone_in_both() {
        near(integrated_loudness(&[sine(1000.0, -23.0, 5.0, RATE)], RATE), -26.0, 0.05);
    }

    #[test]
    fn ignores_silence_and_quiet_passages() {
        let loud = sine(1000.0, -20.0, 10.0, RATE);
        let alone = integrated_loudness(&[&loud, &loud], RATE).unwrap();
        // Within 0.2 LU: the blocks across the edge are partly tone and still count, as the standard says.
        let silence = [loud.clone(), vec![0.0; 10 * RATE as usize]].concat();
        near(integrated_loudness(&[&silence, &silence], RATE), alone, 0.2);
        let quiet = [loud, sine(1000.0, -50.0, 10.0, RATE)].concat();
        near(integrated_loudness(&[&quiet, &quiet], RATE), alone, 0.2);
    }

    #[test]
    fn knows_nothing_about_silence_tiny_clips_or_bad_input() {
        assert_eq!(integrated_loudness(&[vec![0.0; RATE as usize * 2]], RATE), None);
        assert_eq!(integrated_loudness(&[sine(1000.0, -20.0, 0.2, RATE)], RATE), None);
        assert_eq!(integrated_loudness::<Vec<f32>>(&[], RATE), None);
        assert_eq!(integrated_loudness(&[sine(1000.0, -20.0, 1.0, RATE)], 0), None);
    }

    #[test]
    fn weights_a_deep_bass_tone_below_a_mid_tone_of_the_same_level() {
        let at = |f| integrated_loudness(&[sine(f, -20.0, 5.0, RATE)], RATE).unwrap();
        assert!(at(30.0) < at(1000.0) - 1.0);
    }

    #[test]
    fn gives_the_same_answer_fed_in_odd_sized_chunks_as_all_at_once() {
        let s = [sine(440.0, -14.0, 3.0, 44_100), sine(3000.0, -24.0, 2.0, 44_100)].concat();
        let mut m = LoudnessMeter::new(44_100, 2);
        for c in s.chunks(7919) {
            m.push(&[c, c]);
        }
        near(m.value(), integrated_loudness(&[&s, &s], 44_100).unwrap(), 1e-9);
    }

    #[test]
    fn reads_interleaved_pcm_keeping_a_partial_frame_for_the_next_chunk() {
        let bytes: Vec<u8> =
            [0.5f32, -0.5, 0.25, -0.25].iter().flat_map(|x| x.to_le_bytes()).collect();
        let (channels, rest) = deinterleave(&bytes[..14], 2); // one full frame + 6 bytes
        assert_eq!(channels, [vec![0.5], vec![-0.5]]);
        assert_eq!(rest.len(), 6);
    }

    #[test]
    fn rounds_to_a_tenth_and_clamps_to_the_allowed_range() {
        assert_eq!(catalog_loudness(Some(-14.26)), Some(-14.3));
        assert_eq!(catalog_loudness(Some(3.0)), Some(0.0));
        assert_eq!(catalog_loudness(Some(-90.0)), Some(-70.0));
        assert_eq!(catalog_loudness(None), None);
        assert_eq!(catalog_loudness(Some(f64::NAN)), None);
    }

    #[test]
    fn turns_loud_songs_down_to_the_target_and_never_boosts_quiet_ones() {
        let factor = |x| loudness_factor(x, TARGET_LOUDNESS_LUFS);
        assert!((factor(Some(TARGET_LOUDNESS_LUFS + 6.0)) - 0.501).abs() < 5e-4);
        assert_eq!(factor(Some(TARGET_LOUDNESS_LUFS)), 1.0);
        assert_eq!(factor(Some(-30.0)), 1.0);
        assert_eq!(factor(None), 1.0);
    }
}
