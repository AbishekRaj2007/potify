//! Sleep timer: pure decisions about when to fade and stop playback. The player calls [`check_sleep`] often
//! and acts on the answer.
//!
//! - "After N minutes" stores an end time and not a countdown. A countdown drifts when a background tab is
//!   throttled; comparing with the clock is right however late it is checked.
//! - The clock keeps running while paused: it means "stop by 23:30", not "play 30 more minutes".

use thiserror::Error;

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub enum SleepTimer {
    #[default]
    Off,
    After {
        minutes: f64,
        /// Milliseconds since the epoch.
        ends_at: i64,
    },
    /// Not a time: the player checks it when a song ends by itself.
    EndOfTrack,
}

/// Choices offered in the menu.
pub const SLEEP_PRESETS_MIN: [u32; 4] = [15, 30, 45, 60];
/// The volume fades out over this long before the stop, so sleep is not interrupted by a cut.
pub const SLEEP_FADE_MS: i64 = 10_000;
/// Anything longer is almost certainly a bad input.
pub const MAX_SLEEP_MINUTES: f64 = 12.0 * 60.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
#[error("Sleep timer must be between 0 and {MAX_SLEEP_MINUTES} minutes")]
pub struct BadSleepMinutes;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum SleepDecision {
    None,
    /// Multiply the listener's volume by this factor (0 to 1).
    Fade(f64),
    Stop,
}

impl SleepTimer {
    /// A timer that stops playback `minutes` from `now`.
    pub fn after(minutes: f64, now: i64) -> Result<Self, BadSleepMinutes> {
        if minutes > 0.0 && minutes <= MAX_SLEEP_MINUTES {
            Ok(Self::After { minutes, ends_at: now + (minutes * 60_000.0) as i64 })
        } else {
            Err(BadSleepMinutes)
        }
    }

    /// Milliseconds left, or `None` when the timer is not a time.
    pub fn remaining_ms(self, now: i64) -> Option<i64> {
        match self {
            Self::After { ends_at, .. } => Some((ends_at - now).max(0)),
            _ => None,
        }
    }

    /// True when the player should stop and not advance after a song ends by itself.
    pub fn stops_at_track_end(self) -> bool {
        self == Self::EndOfTrack
    }
}

/// What the player should do now. In the last `fade_ms` the volume falls on a squared curve: loudness is
/// heard roughly logarithmically, so a linear fade seems to do nothing for most of its length.
pub fn check_sleep(t: SleepTimer, now: i64, fade_ms: i64) -> SleepDecision {
    match t.remaining_ms(now) {
        None => SleepDecision::None,
        Some(0) => SleepDecision::Stop,
        Some(left) if left < fade_ms => {
            let x = left as f64 / fade_ms as f64;
            SleepDecision::Fade(x * x)
        }
        Some(_) => SleepDecision::None,
    }
}

/// "4:05" or "1:02:30", rounded up so it never shows 0:00 while still running.
pub fn format_remaining(ms: i64) -> String {
    let total = (ms.max(0) + 999) / 1000;
    let (h, m, s) = (total / 3600, total % 3600 / 60, total % 60);
    if h > 0 { format!("{h}:{m:02}:{s:02}") } else { format!("{m}:{s:02}") }
}

#[cfg(test)]
mod tests {
    use proptest::prelude::*;

    use super::*;

    const T0: i64 = 1_700_000_000_000;
    const MIN: i64 = 60_000;

    fn after(minutes: f64) -> SleepTimer {
        SleepTimer::after(minutes, T0).unwrap()
    }

    fn check(t: SleepTimer, now: i64) -> SleepDecision {
        check_sleep(t, now, SLEEP_FADE_MS)
    }

    #[test]
    fn ends_the_given_number_of_minutes_after_it_was_set() {
        let t = after(30.0);
        assert_eq!(t.remaining_ms(T0 + MIN), Some(29 * MIN));
        assert_eq!(t.remaining_ms(T0 + 31 * MIN), Some(0));
    }

    #[test]
    fn rejects_bad_durations() {
        for bad in [0.0, -5.0, f64::NAN, f64::INFINITY, MAX_SLEEP_MINUTES + 1.0] {
            assert_eq!(SleepTimer::after(bad, T0), Err(BadSleepMinutes));
        }
    }

    #[test]
    fn does_nothing_then_fades_then_stops() {
        let t = after(1.0);
        assert_eq!(check(t, T0), SleepDecision::None);
        assert_eq!(check(t, T0 + MIN - SLEEP_FADE_MS - 1), SleepDecision::None);
        assert_eq!(check(t, T0 + MIN - SLEEP_FADE_MS / 2), SleepDecision::Fade(0.25));
        assert_eq!(check(t, T0 + MIN), SleepDecision::Stop);
        assert_eq!(check(t, T0 + 10 * MIN), SleepDecision::Stop, "checked late, still stops");
    }

    #[test]
    fn off_and_end_of_track_never_fire_on_time() {
        for t in [SleepTimer::Off, SleepTimer::EndOfTrack] {
            assert_eq!(check(t, T0 + 1_000_000_000_000), SleepDecision::None);
        }
        assert!(SleepTimer::EndOfTrack.stops_at_track_end());
        assert!(!SleepTimer::Off.stops_at_track_end() && !after(5.0).stops_at_track_end());
    }

    #[test]
    fn a_zero_fade_window_stops_without_fading() {
        assert_eq!(check_sleep(after(1.0), T0 + MIN - 1, 0), SleepDecision::None);
        assert_eq!(check_sleep(after(1.0), T0 + MIN, 0), SleepDecision::Stop);
    }

    #[test]
    fn formats_the_countdown_rounding_up() {
        let cases =
            [(0, "0:00"), (1, "0:01"), (65_000, "1:05"), (3_750_000, "1:02:30"), (-50, "0:00")];
        for (ms, want) in cases {
            assert_eq!(format_remaining(ms), want);
        }
    }

    proptest! {
        #[test]
        fn the_fade_never_rises_and_the_stop_is_on_time(
            minutes in 1..=720i64, mut offsets in prop::collection::vec(0..=721 * MIN, 2..40),
        ) {
            offsets.sort_unstable();
            let t = after(minutes as f64);
            let mut prev = 1.0;
            for now in offsets.into_iter().map(|o| T0 + o) {
                let d = check(t, now);
                let factor = match d {
                    SleepDecision::None => 1.0,
                    SleepDecision::Fade(f) => f,
                    SleepDecision::Stop => 0.0,
                };
                prop_assert!((0.0..=prev).contains(&factor));
                prop_assert_eq!(d == SleepDecision::Stop, now >= T0 + minutes * MIN);
                prev = factor;
            }
        }
    }
}
