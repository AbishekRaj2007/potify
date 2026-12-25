//! Counts a play only after about 30 s of real audio output. It adds up media time, so pauses, buffering
//! and seeks do not count and skipping around cannot inflate popularity.

use crate::types::MIN_COUNTED_PLAY_MS;

/// Largest forward step still treated as continuous playback (players report about 4 times a second).
const MAX_CONTINUOUS_STEP_S: f64 = 1.5;

#[derive(Debug, Clone, Default)]
pub struct PlayCounter {
    accumulated_ms: f64,
    last_time_s: Option<f64>,
    counted: bool,
}

impl PlayCounter {
    /// A counter for a song that starts now.
    pub fn new() -> Self {
        Self::default()
    }

    /// Report the player's position. True exactly once per song: when the play becomes countable.
    pub fn tick(&mut self, current_time_s: f64, playing: bool, seeking: bool) -> bool {
        let last = self.last_time_s.replace(current_time_s);
        if self.counted {
            return false;
        }
        if let Some(last) = last.filter(|_| playing && !seeking) {
            let step = current_time_s - last;
            if step > 0.0 && step <= MAX_CONTINUOUS_STEP_S {
                self.accumulated_ms += step * 1000.0;
            }
        }
        self.counted = self.accumulated_ms >= MIN_COUNTED_PLAY_MS;
        self.counted
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// How many plays are counted for these positions.
    fn count(times: impl IntoIterator<Item = f64>, playing: bool) -> usize {
        let mut c = PlayCounter::new();
        times.into_iter().filter(|t| c.tick(*t, playing, false)).count()
    }

    /// Positions from 0 to `end` seconds, 4 times a second.
    fn listen(end: u32) -> impl Iterator<Item = f64> {
        (0..=end * 4).map(|i| f64::from(i) / 4.0)
    }

    #[test]
    fn counts_once_after_30_s_of_continuous_audio() {
        assert_eq!(count(listen(29), true), 0);
        assert_eq!(count(listen(45), true), 1);
    }

    #[test]
    fn paused_time_does_not_count() {
        assert_eq!(count(listen(40), false), 0);
    }

    #[test]
    fn seeking_forward_does_not_inflate_the_count() {
        assert_eq!(count(listen(10).chain([100.0, 200.0, 300.0]), true), 0);
        let mut c = PlayCounter::new();
        assert!(!listen(60).any(|t| c.tick(t, true, true)));
    }
}
