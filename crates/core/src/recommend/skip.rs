use crate::types::MIN_COUNTED_PLAY_MS;

/// Under a second is a mis-tap or a song that never really started: it says nothing about taste.
const MIN_LISTEN_MS: f64 = 1000.0;

/// Was this a skip? The person left a song they had really started before it counted as a play. A short song
/// is a skip if they left before halfway. An unknown length falls back to the 30 s rule.
pub fn is_skip(listened_ms: f64, duration_s: f64) -> bool {
    let limit = if duration_s.is_finite() && duration_s > 0.0 {
        MIN_COUNTED_PLAY_MS.min(duration_s * 1000.0 / 2.0)
    } else {
        MIN_COUNTED_PLAY_MS
    };
    (MIN_LISTEN_MS..limit).contains(&listened_ms)
}

#[cfg(test)]
mod tests {
    use proptest::prelude::*;

    use super::*;

    #[test]
    fn leaving_a_normal_song_early_is_a_skip_and_a_counted_play_is_not() {
        assert!(is_skip(8_000.0, 200.0));
        assert!(!is_skip(30_000.0, 200.0) && !is_skip(120_000.0, 200.0));
        assert!(!is_skip(400.0, 200.0) && !is_skip(0.0, 200.0) && !is_skip(f64::NAN, 100.0));
    }

    #[test]
    fn a_short_song_is_skipped_only_if_left_before_halfway() {
        assert!(is_skip(5_000.0, 20.0));
        assert!(!is_skip(12_000.0, 20.0) && !is_skip(20_000.0, 20.0));
    }

    #[test]
    fn an_unknown_length_falls_back_to_the_30_s_rule() {
        assert!(is_skip(10_000.0, 0.0));
        assert!(!is_skip(31_000.0, f64::NAN));
    }

    proptest! {
        #[test]
        fn a_skip_and_a_counted_play_never_overlap(ms in 30_000.0..600_000.0f64, d in 0.0..900.0f64) {
            prop_assert!(!is_skip(ms, d));
        }
    }
}
