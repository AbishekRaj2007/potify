use std::collections::{HashMap, HashSet};

use super::{
    Signal, SignalKind,
    decay::{HALF_LIFE_MS, recency_weight},
    keys::{album_key, norm_key},
};
use crate::js;

/// How much each kind of signal says about taste. A like is worth three plays; a skip is a mild "no".
fn weight(kind: SignalKind) -> f64 {
    match kind {
        SignalKind::Play => 1.0,
        SignalKind::Like => 3.0,
        SignalKind::Skip => -0.8,
        SignalKind::Hide => -5.0,
    }
}

/// What the device has learned about one person's taste.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Profile {
    /// Decayed score per artist (normalised name). It can be negative.
    pub artists: HashMap<String, f64>,
    /// The artist's name as it was last written, for showing what was learned.
    pub artist_names: HashMap<String, String>,
    /// Decayed score per album (artist and album).
    pub albums: HashMap<String, f64>,
    /// Decayed score per song.
    pub songs: HashMap<String, f64>,
    /// Raw counts, used to word the "why this" line honestly.
    pub artist_plays: HashMap<String, u32>,
    pub artist_likes: HashMap<String, u32>,
    /// The most recent counted play of each song, in ms.
    pub last_played: HashMap<String, f64>,
    /// Songs marked "Not interested".
    pub hidden: HashSet<String>,
    /// How many signals were used. 0 means a new listener, with nothing personal to recommend yet.
    pub signal_count: usize,
}

fn bump(map: &mut HashMap<String, f64>, key: String, by: f64) {
    if !key.is_empty() {
        *map.entry(key).or_default() += by;
    }
}

fn count(map: &mut HashMap<String, u32>, key: String) {
    if !key.is_empty() {
        *map.entry(key).or_default() += 1;
    }
}

impl Profile {
    pub fn build(signals: &[Signal], now: f64) -> Self {
        let mut p = Self::default();
        // A damaged row says nothing.
        let mut signals: Vec<&Signal> =
            signals.iter().filter(|s| !s.infohash.is_empty() && s.at.is_finite()).collect();
        // Oldest first. Adding decimals in another order changes the last digit, which could swap two songs
        // with equal scores, so the order of the input must not matter.
        signals.sort_by(|a, b| {
            let rest = |s: &Signal| (s.infohash.clone(), s.artist.clone(), s.album.clone());
            (a.at.total_cmp(&b.at))
                .then_with(|| weight(a.kind).total_cmp(&weight(b.kind)))
                .then_with(|| rest(a).cmp(&rest(b)))
        });
        for s in signals {
            p.signal_count += 1;
            let w = weight(s.kind) * recency_weight(now - s.at, HALF_LIFE_MS);
            bump(&mut p.songs, s.infohash.clone(), w);
            if s.kind == SignalKind::Hide {
                // It is about this song only: it must not turn a liked artist into a disliked one.
                p.hidden.insert(s.infohash.clone());
                continue;
            }
            let artist = norm_key(&s.artist);
            if !artist.is_empty() {
                p.artist_names.insert(artist.clone(), js::trim(&s.artist).to_owned());
            }
            bump(&mut p.artists, artist.clone(), w);
            bump(&mut p.albums, album_key(&s.artist, s.album.as_deref()), w);
            match s.kind {
                SignalKind::Play => {
                    count(&mut p.artist_plays, artist);
                    let last = p.last_played.entry(s.infohash.clone()).or_insert(0.0);
                    *last = last.max(s.at);
                }
                SignalKind::Like => count(&mut p.artist_likes, artist),
                SignalKind::Skip | SignalKind::Hide => {}
            }
        }
        p
    }
}

#[cfg(test)]
mod tests {
    use super::{super::DAY_MS, *};

    const NOW: f64 = 1.79e12;

    fn sig(kind: SignalKind, song: &str) -> Signal {
        Signal {
            kind,
            at: NOW,
            infohash: song.into(),
            artist: "Cover Band".into(),
            album: Some("First".into()),
        }
    }

    fn near(a: f64, b: f64) -> bool {
        (a - b).abs() < 1e-9
    }

    #[test]
    fn starts_empty_for_a_new_listener() {
        assert_eq!(Profile::build(&[], NOW), Profile::default());
    }

    #[test]
    fn adds_up_plays_per_artist_album_and_song() {
        use SignalKind::Play;
        let p = Profile::build(&[sig(Play, "a"), sig(Play, "b"), sig(Play, "a")], NOW);
        assert!(near(p.artists["cover band"], 3.0) && near(p.albums["cover band|first"], 3.0));
        assert!(near(p.songs["a"], 2.0));
        assert_eq!(p.artist_plays["cover band"], 3);
    }

    #[test]
    fn weighs_a_like_above_a_play_and_a_skip_below_zero_and_lets_old_signals_fade() {
        let one = |kind, at| Profile::build(&[Signal { at, ..sig(kind, "a") }], NOW).artists["cover band"];
        assert!(one(SignalKind::Like, NOW) > one(SignalKind::Play, NOW));
        assert!(one(SignalKind::Skip, NOW) < 0.0);
        assert!(near(one(SignalKind::Play, NOW - 60.0 * DAY_MS), 0.25));
    }

    #[test]
    fn remembers_the_latest_play_of_each_song_in_any_order() {
        let at = |days| Signal { at: NOW - days * DAY_MS, ..sig(SignalKind::Play, "a") };
        assert_eq!(Profile::build(&[at(1.0), at(3.0)], NOW).last_played["a"], NOW - DAY_MS);
    }

    #[test]
    fn not_interested_hides_that_song_and_leaves_the_artist_alone() {
        let p = Profile::build(&[sig(SignalKind::Like, "a"), sig(SignalKind::Hide, "d")], NOW);
        assert!(near(p.artists["cover band"], 3.0) && near(p.albums["cover band|first"], 3.0));
        assert!(p.hidden.contains("d") && p.songs["d"] < 0.0);
    }

    #[test]
    fn ignores_damaged_rows_and_treats_a_missing_artist_as_unknown() {
        let play = |song: &str| sig(SignalKind::Play, song);
        let rows = [
            play(""),
            Signal { at: f64::NAN, ..play("a") },
            Signal { artist: String::new(), ..play("a") },
        ];
        let p = Profile::build(&rows, NOW);
        assert_eq!((p.signal_count, p.artists.len(), p.songs.len()), (1, 0, 1));
    }

    #[test]
    fn matches_artists_whatever_their_capitalisation() {
        let loud = Signal { artist: "COVER band ".into(), ..sig(SignalKind::Play, "a") };
        let p = Profile::build(&[loud, sig(SignalKind::Play, "a")], NOW);
        assert_eq!(p.artist_plays["cover band"], 2);
    }
}
