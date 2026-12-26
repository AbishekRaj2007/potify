use std::collections::HashMap;

use crate::recommend::{HALF_LIFE_MS, recency_weight};

/// One counted play. The order of a list of plays does not matter.
#[derive(Debug, Clone, PartialEq)]
pub struct PlayEvent {
    /// Milliseconds since the epoch, when the play counted (about 30 s into the song).
    pub at: f64,
    pub infohash: String,
}

/// Two plays further apart than this are not "one after the other". Consecutive plays are about one song
/// apart; 20 minutes allows long songs.
pub const DEFAULT_MAX_GAP_MS: f64 = 20.0 * 60.0 * 1000.0;

/// "After song A, this person usually plays B": a first-order Markov chain over the plays this device
/// already keeps. A wrong guess costs bandwidth, so the model is small, explainable and able to say "I don't
/// know" (see [`confident_prediction`]).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct NextSongModel {
    /// `from[a][b]` is how strongly "b after a" was seen, after decay.
    from: HashMap<String, HashMap<String, f64>>,
    /// Sum of each row. It is added up in time order, because summing a `HashMap` later would give a
    /// slightly different total on each run.
    totals: HashMap<String, f64>,
}

impl NextSongModel {
    pub fn build(plays: &[PlayEvent], now: f64) -> Self {
        let mut sorted: Vec<&PlayEvent> =
            plays.iter().filter(|p| p.at.is_finite() && !p.infohash.is_empty()).collect();
        sorted.sort_by(|a, b| a.at.total_cmp(&b.at));
        let mut model = Self::default();
        for pair in sorted.windows(2) {
            let (a, b) = (pair[0], pair[1]);
            let gap = b.at - a.at;
            // A song that repeats is already on the device, so it is never worth predicting.
            if a.infohash == b.infohash || gap <= 0.0 || gap > DEFAULT_MAX_GAP_MS {
                continue;
            }
            let w = recency_weight(now - b.at, HALF_LIFE_MS);
            if w > 0.0 {
                let row = model.from.entry(a.infohash.clone()).or_default();
                *row.entry(b.infohash.clone()).or_default() += w;
                *model.totals.entry(a.infohash.clone()).or_default() += w;
            }
        }
        model
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Prediction {
    pub infohash: String,
    /// Share of the times the current song was followed by this one, 0 to 1.
    pub probability: f64,
    /// How much evidence there is: roughly "how many recent times".
    pub weight: f64,
}

/// Songs that followed `current`, most likely first. Excluded songs still count in the probabilities.
pub fn predict_next(model: &NextSongModel, current: &str, exclude: &[&str]) -> Vec<Prediction> {
    let (Some(row), Some(total)) = (model.from.get(current), model.totals.get(current)) else {
        return Vec::new();
    };
    let mut out: Vec<Prediction> = row
        .iter()
        .filter(|(infohash, _)| !exclude.contains(&infohash.as_str()))
        .map(|(infohash, weight)| Prediction {
            infohash: infohash.clone(),
            probability: weight / total,
            weight: *weight,
        })
        .collect();
    out.sort_by(|a, b| {
        b.probability.total_cmp(&a.probability).then_with(|| a.infohash.cmp(&b.infohash))
    });
    out
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Confidence {
    /// The guess must be at least this likely.
    pub min_probability: f64,
    /// And seen about this many recent times, so one accident is not a habit.
    pub min_weight: f64,
}

/// Chosen with the simulator (`docs/sim-results-prefetch.md`): looser settings start a few more songs
/// instantly but waste noticeably more data on wrong guesses.
impl Default for Confidence {
    fn default() -> Self {
        Self { min_probability: 0.5, min_weight: 2.0 }
    }
}

/// The top prediction if the model is sure enough to spend bandwidth on it.
pub fn confident_prediction(predictions: &[Prediction], c: Confidence) -> Option<&Prediction> {
    predictions.first().filter(|p| p.probability >= c.min_probability && p.weight >= c.min_weight)
}

#[cfg(test)]
mod tests {
    use proptest::prelude::*;

    use super::*;
    use crate::recommend::DAY_MS;

    const MIN: f64 = 60_000.0;
    const NOW: f64 = 1000.0 * DAY_MS;

    /// Plays one after another, 4 minutes apart, the last one `days` ago.
    fn session(ids: &str, days: f64) -> Vec<PlayEvent> {
        let last = ids.len() - 1;
        let at = |i: usize| NOW - days * DAY_MS - (last - i) as f64 * 4.0 * MIN;
        ids.char_indices().map(|(i, c)| PlayEvent { at: at(i), infohash: c.into() }).collect()
    }

    fn model(sessions: &[Vec<PlayEvent>]) -> NextSongModel {
        NextSongModel::build(&sessions.concat(), NOW)
    }

    fn after(m: &NextSongModel, current: &str) -> Vec<String> {
        predict_next(m, current, &[]).into_iter().map(|p| p.infohash).collect()
    }

    #[test]
    fn counts_which_song_followed_which_in_any_order() {
        let mut plays = [session("abc", 1.0), session("ab", 0.0)].concat();
        let m = NextSongModel::build(&plays, NOW);
        assert_eq!((after(&m, "a"), after(&m, "b")), (vec!["b".into()], vec!["c".into()]));
        assert!(predict_next(&m, "a", &[])[0].weight > 1.9);
        plays.reverse();
        assert_eq!(NextSongModel::build(&plays, NOW), m);
    }

    #[test]
    fn does_not_link_plays_across_a_long_break_or_a_repeat() {
        let play = |id: &str, at| PlayEvent { at, infohash: id.into() };
        let apart = [play("a", NOW - DEFAULT_MAX_GAP_MS - 1.0), play("b", NOW)];
        assert!(after(&NextSongModel::build(&apart, NOW), "a").is_empty());
        assert!(after(&model(&[session("aaa", 0.0)]), "a").is_empty());
        assert!(after(&model(&[session("ab", 0.0)]), "zzz").is_empty());
    }

    #[test]
    fn recent_habits_outweigh_old_ones() {
        let m = model(&[session("ab", 90.0), session("ab", 91.0), session("ac", 0.0)]);
        assert_eq!(after(&m, "a")[0], "c");
    }

    #[test]
    fn skips_broken_entries() {
        let mut plays = session("ac", 0.0);
        plays.push(PlayEvent { at: NOW - MIN, infohash: String::new() });
        plays.push(PlayEvent { at: f64::NAN, infohash: "b".into() });
        assert_eq!(after(&NextSongModel::build(&plays, NOW), "a"), ["c"]);
    }

    #[test]
    fn keeps_honest_probabilities_when_songs_are_excluded() {
        let m = model(&[session("ab", 0.0), session("ab", 1.0), session("ac", 2.0)]);
        assert_eq!(after(&m, "a"), ["b", "c"]);
        let p = predict_next(&m, "a", &["b"]);
        assert!(p.len() == 1 && p[0].probability < 0.5);
    }

    #[test]
    fn says_i_dont_know_for_an_accident_or_a_coin_flip() {
        let once = predict_next(&model(&[session("ab", 0.0)]), "a", &[]);
        assert_eq!(confident_prediction(&once, Confidence::default()), None);
        let p =
            |id: &str, probability| Prediction { infohash: id.into(), probability, weight: 5.0 };
        assert_eq!(
            confident_prediction(&[p("b", 0.34), p("c", 0.33)], Confidence::default()),
            None
        );
        let habit = model(&[session("ab", 0.0), session("ab", 1.0), session("ab", 2.0)]);
        let guess = predict_next(&habit, "a", &[]);
        assert_eq!(confident_prediction(&guess, Confidence::default()).unwrap().infohash, "b");
    }

    proptest! {
        #[test]
        fn probabilities_are_sorted_and_add_up_to_at_most_one(
            plays in prop::collection::vec(("[a-e]", 0..400u32), 0..60), current in "[a-e]",
        ) {
            let plays: Vec<_> = plays
                .into_iter()
                .map(|(infohash, at)| PlayEvent { infohash, at: f64::from(at) * MIN })
                .collect();
            let p = predict_next(&NextSongModel::build(&plays, 400.0 * MIN), &current, &[]);
            prop_assert!(p.iter().all(|x| x.infohash != current && x.probability > 0.0));
            prop_assert!(p.windows(2).all(|w| w[0].probability >= w[1].probability));
            prop_assert!(p.iter().map(|x| x.probability).sum::<f64>() <= 1.0 + 1e-9);
        }
    }
}
