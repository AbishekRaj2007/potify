//! Gapless playback: the next song is loaded on the player's second audio element shortly before the
//! current one ends, so at the end the player only switches elements.
//!
//! Two audio elements cannot join songs to the sample, and AAC files carry a little padding at each end.
//! "Gapless" here means no fetch or decoder delay between songs, which is what listeners hear as a gap.

use crate::crossfade::MAX_CROSSFADE_S;

/// How long before the end of a song (plus any crossfade) the next one starts loading.
pub const PREROLL_LEAD_S: f64 = 15.0;
/// The lead when the listener saves data: if they stop in the last seconds, less was downloaded for
/// nothing. It is not used for slow connections, which need more time and not less.
pub const PREROLL_LEAD_SAVING_S: f64 = 5.0;

/// What the platform says about the connection. Every field is optional information.
#[derive(Debug, Clone, Copy, Default)]
pub struct NetworkInfo<'a> {
    /// The person turned on "data saver".
    pub save_data: bool,
    /// `wifi`, `ethernet`, `cellular`, `none` ...
    pub kind: Option<&'a str>,
    /// `4g`, `3g`, `2g`, `slow-2g`: a speed estimate, not the radio.
    pub effective_type: Option<&'a str>,
    /// The phone says the connection is metered.
    pub metered: bool,
}

/// Does this connection ask us to save data?
pub fn is_data_saving(net: &NetworkInfo) -> bool {
    net.save_data || net.metered || net.kind == Some("cellular")
}

#[derive(Debug, Clone, Copy)]
pub struct PrerollInput<'a> {
    /// The listener's "no gap between songs" setting.
    pub gapless: bool,
    /// Crossfade setting in seconds. A crossfade also needs the next song early.
    pub crossfade_s: f64,
    /// NaN while unknown.
    pub duration_s: f64,
    pub current_time_s: f64,
    pub paused: bool,
    pub current_id: Option<&'a str>,
    /// What plays after this song when it ends by itself.
    pub next_id: Option<&'a str>,
    /// The sleep timer stops at the end of this song, so nothing plays next.
    pub sleep_stops_at_end: bool,
    pub data_saving: bool,
}

/// How many seconds before the end to start loading the next song.
pub fn preroll_lead_s(crossfade_s: f64, data_saving: bool) -> f64 {
    let fade = if crossfade_s.is_finite() { crossfade_s.clamp(0.0, MAX_CROSSFADE_S) } else { 0.0 };
    fade + if data_saving { PREROLL_LEAD_SAVING_S } else { PREROLL_LEAD_S }
}

/// Load the next song on the idle element now? Only while a song is really playing near its end and a
/// different song comes next.
pub fn should_preroll(i: &PrerollInput) -> bool {
    let remaining = i.duration_s - i.current_time_s;
    (i.gapless || i.crossfade_s > 0.0)
        && !i.paused
        && !i.sleep_stops_at_end
        && i.next_id.is_some()
        && i.next_id != i.current_id
        && i.duration_s.is_finite()
        && i.current_time_s > 0.0
        && remaining > 0.0
        && remaining <= preroll_lead_s(i.crossfade_s, i.data_saving)
}

#[cfg(test)]
mod tests {
    use proptest::prelude::*;

    use super::*;
    use crate::crossfade::{CrossfadeStartInput, should_start_crossfade};

    const BASE: PrerollInput = PrerollInput {
        gapless: true,
        crossfade_s: 0.0,
        duration_s: 200.0,
        current_time_s: 190.0,
        paused: false,
        current_id: Some("a"),
        next_id: Some("b"),
        sleep_stops_at_end: false,
        data_saving: false,
    };

    #[test]
    fn loads_the_next_song_within_the_lead_before_the_end() {
        assert!(should_preroll(&BASE));
        let early = 200.0 - PREROLL_LEAD_S - 1.0;
        assert!(!should_preroll(&PrerollInput { current_time_s: early, ..BASE }));
    }

    #[test]
    fn starts_earlier_by_the_crossfade_and_a_crossfade_alone_is_enough() {
        let at = PrerollInput { current_time_s: 200.0 - PREROLL_LEAD_S - 5.0, ..BASE };
        assert!(!should_preroll(&at));
        assert!(should_preroll(&PrerollInput { crossfade_s: 6.0, ..at }));
        assert!(should_preroll(&PrerollInput { gapless: false, crossfade_s: 6.0, ..BASE }));
    }

    #[test]
    fn does_nothing_when_there_is_nothing_to_load() {
        for i in [
            PrerollInput { gapless: false, ..BASE },
            PrerollInput { paused: true, ..BASE },
            PrerollInput { next_id: None, ..BASE },
            PrerollInput { next_id: Some("a"), ..BASE },
            PrerollInput { sleep_stops_at_end: true, ..BASE },
        ] {
            assert!(!should_preroll(&i), "{i:?}");
        }
    }

    #[test]
    fn handles_short_songs_unknown_durations_and_the_very_start_or_end() {
        let at = |duration_s, current_time_s| {
            should_preroll(&PrerollInput { duration_s, current_time_s, ..BASE })
        };
        assert!(at(8.0, 1.0));
        assert!(
            !at(8.0, 0.0) && !at(f64::NAN, 190.0) && !at(f64::INFINITY, 190.0) && !at(200.0, 200.0)
        );
    }

    #[test]
    fn waits_for_the_last_5_s_when_the_connection_saves_data() {
        let saving =
            |t| should_preroll(&PrerollInput { current_time_s: t, data_saving: true, ..BASE });
        assert!(!saving(194.0) && saving(197.0));
        assert_eq!(preroll_lead_s(6.0, true), PREROLL_LEAD_SAVING_S + 6.0);
    }

    #[test]
    fn data_saver_metered_and_cellular_save_data() {
        let base = NetworkInfo::default();
        assert!(is_data_saving(&NetworkInfo { save_data: true, ..base }));
        assert!(is_data_saving(&NetworkInfo { metered: true, ..base }));
        assert!(is_data_saving(&NetworkInfo { kind: Some("cellular"), ..base }));
        assert!(
            !is_data_saving(&NetworkInfo { kind: Some("wifi"), ..base }) && !is_data_saving(&base)
        );
    }

    #[test]
    fn the_lead_is_clamped_to_the_longest_crossfade() {
        assert_eq!(preroll_lead_s(-4.0, false), PREROLL_LEAD_S);
        assert_eq!(preroll_lead_s(99.0, false), PREROLL_LEAD_S + MAX_CROSSFADE_S);
        assert_eq!(preroll_lead_s(f64::NAN, false), PREROLL_LEAD_S);
    }

    proptest! {
        #[test]
        fn whenever_a_crossfade_starts_the_next_song_was_already_due(
            fade in 1..=12u8, duration in 1.0..600.0f64, frac in 0.0..=1.0f64,
        ) {
            let (crossfade_s, current_time_s) = (f64::from(fade), duration * frac);
            let fading = should_start_crossfade(&CrossfadeStartInput {
                crossfade_s, duration_s: duration, current_time_s, paused: false,
                current_id: Some("a"), next_id: Some("b"), sleep_stops_at_end: false,
            });
            let i = PrerollInput { gapless: false, crossfade_s, duration_s: duration, current_time_s, ..BASE };
            prop_assert!(!fading || should_preroll(&i));
        }
    }
}
