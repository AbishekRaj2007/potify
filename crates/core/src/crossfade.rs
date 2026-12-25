//! Crossfade between songs: the next song starts while the current one fades out. The player does the audio
//! work with two audio elements; the decisions are here, pure and tested.

use std::f64::consts::FRAC_PI_2;

/// Longest crossfade offered, in seconds. Longer ones blur songs together more than most people want.
pub const MAX_CROSSFADE_S: f64 = 12.0;

#[derive(Debug, Clone, Copy)]
pub struct CrossfadeStartInput<'a> {
    /// The listener's setting; 0 is off.
    pub crossfade_s: f64,
    /// NaN while the duration is unknown, as audio elements report it.
    pub duration_s: f64,
    pub current_time_s: f64,
    pub paused: bool,
    pub current_id: Option<&'a str>,
    /// What plays after this song when it ends by itself, or `None` at the end of the queue.
    pub next_id: Option<&'a str>,
    /// The sleep timer stops at the end of this song: let it end normally.
    pub sleep_stops_at_end: bool,
}

/// Start fading into the next song now? Only near the end of a song that is really playing, when there is a
/// different song to go to, and when the song is at least twice as long as the fade.
pub fn should_start_crossfade(i: &CrossfadeStartInput) -> bool {
    let fade = i.crossfade_s.min(MAX_CROSSFADE_S);
    let remaining = i.duration_s - i.current_time_s;
    fade > 0.0
        && !i.paused
        && !i.sleep_stops_at_end
        && i.next_id.is_some()
        && i.next_id != i.current_id
        && i.duration_s.is_finite()
        && i.duration_s >= 2.0 * fade
        && i.current_time_s > 0.0
        && remaining > 0.0
        && remaining <= fade
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Gains {
    pub out: f64,
    pub in_: f64,
}

/// Equal-power gains (0 to 1) for the song fading out and the one fading in. Each follows its own position,
/// so a next song that takes a moment to start fades in from silence.
pub fn crossfade_gains(out_remaining_s: f64, in_elapsed_s: f64, fade_s: f64) -> Gains {
    let curve = |x: f64| {
        if !x.is_finite() || x <= 0.0 {
            0.0
        } else if x >= 1.0 {
            1.0
        } else {
            (FRAC_PI_2 * x).sin()
        }
    };
    if fade_s > 0.0 {
        Gains { out: curve(out_remaining_s / fade_s), in_: curve(in_elapsed_s / fade_s) }
    } else {
        Gains { out: 0.0, in_: 1.0 }
    }
}

#[cfg(test)]
mod tests {
    use proptest::prelude::*;

    use super::*;

    const BASE: CrossfadeStartInput = CrossfadeStartInput {
        crossfade_s: 6.0,
        duration_s: 200.0,
        current_time_s: 195.0,
        paused: false,
        current_id: Some("a"),
        next_id: Some("b"),
        sleep_stops_at_end: false,
    };

    #[test]
    fn starts_within_the_last_fade_length_of_a_playing_song() {
        assert!(should_start_crossfade(&BASE));
        assert!(!should_start_crossfade(&CrossfadeStartInput { current_time_s: 190.0, ..BASE }));
    }

    #[test]
    fn never_fades_when_off_paused_at_the_end_on_repeat_one_or_before_a_sleep_stop() {
        for i in [
            CrossfadeStartInput { crossfade_s: 0.0, ..BASE },
            CrossfadeStartInput { paused: true, ..BASE },
            CrossfadeStartInput { next_id: None, ..BASE },
            CrossfadeStartInput { next_id: Some("a"), ..BASE },
            CrossfadeStartInput { sleep_stops_at_end: true, ..BASE },
        ] {
            assert!(!should_start_crossfade(&i), "{i:?}");
        }
    }

    #[test]
    fn leaves_short_songs_and_unknown_durations_alone() {
        let short = CrossfadeStartInput { duration_s: 10.0, current_time_s: 6.0, ..BASE };
        assert!(!should_start_crossfade(&short));
        assert!(!should_start_crossfade(&CrossfadeStartInput { duration_s: f64::NAN, ..BASE }));
    }

    #[test]
    fn keeps_constant_power_from_start_to_end() {
        assert_eq!(crossfade_gains(6.0, 0.0, 6.0), Gains { out: 1.0, in_: 0.0 });
        let mid = crossfade_gains(3.0, 3.0, 6.0);
        assert!((mid.out - std::f64::consts::FRAC_1_SQRT_2).abs() < 1e-9);
        assert!((mid.out.powi(2) + mid.in_.powi(2) - 1.0).abs() < 1e-9); // no dip in the middle
        assert_eq!(crossfade_gains(0.0, 6.0, 6.0), Gains { out: 0.0, in_: 1.0 });
    }

    #[test]
    fn keeps_the_incoming_song_silent_until_it_has_really_started() {
        assert_eq!(crossfade_gains(2.0, 0.0, 6.0).in_, 0.0);
    }

    proptest! {
        #[test]
        fn gains_stay_in_range_and_never_go_backwards(t in -5.0..20.0f64, dt in 0.0..5.0f64, fade in 0.5..12.0f64) {
            let a = crossfade_gains(fade - t, t, fade);
            let b = crossfade_gains(fade - t - dt, t + dt, fade);
            for g in [a.out, a.in_, b.out, b.in_] {
                prop_assert!((0.0..=1.0).contains(&g));
            }
            prop_assert!(b.out <= a.out + 1e-12 && b.in_ >= a.in_ - 1e-12);
        }
    }
}
