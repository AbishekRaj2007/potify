//! Scoring, shelves and explanations: the TypeScript cases and invariants.

use std::collections::{HashMap, HashSet};

use proptest::prelude::*;
use swarmplay_core::recommend::*;

const NOW: f64 = 1.79e12;

fn hash(n: u32) -> String {
    format!("{n:040x}")
}

fn song(n: u32, artist: &str) -> Candidate {
    Candidate {
        infohash: hash(n),
        title: format!("Song {n}"),
        artist: artist.into(),
        ..Candidate::default()
    }
}

fn shared(n: u32, artist: &str, sharers: u32) -> Candidate {
    Candidate { sharers, ..song(n, artist) }
}

fn sig(kind: SignalKind, c: &Candidate) -> Signal {
    Signal {
        kind,
        at: NOW,
        infohash: c.infohash.clone(),
        artist: c.artist.clone(),
        album: c.album.clone(),
    }
}

fn play(c: &Candidate, age_days: f64) -> Signal {
    Signal { at: NOW - age_days * DAY_MS, ..sig(SignalKind::Play, c) }
}

fn profile(signals: &[Signal]) -> Profile {
    Profile::build(signals, NOW)
}

fn score(c: &Candidate, signals: &[Signal]) -> ScoreParts {
    score_candidate(c, &profile(signals), NOW)
}

fn titles<'a>(sections: &[Section<'a>], id: SectionId) -> Vec<&'a str> {
    let shelf = sections.iter().find(|s| s.id == id);
    shelf.map(|s| s.items.iter().map(|i| i.item.title.as_str()).collect()).unwrap_or_default()
}

// ---- scoring ----

#[test]
fn knows_nothing_without_history_except_what_starts_fast() {
    let s = score(&song(1, "A"), &[]);
    assert_eq!((s.taste, s.repeat, s.fast_start, s.total), (0.0, 0.0, 0.0, 0.0));
    assert!(score(&Candidate { on_device: true, ..song(1, "A") }, &[]).fast_start > 0.0);
    let at = |n| score(&shared(1, "A", n), &[]).fast_start;
    assert!(at(4) > 0.0);
    assert_eq!(at(5), at(500), "popularity cannot crowd out taste");
}

#[test]
fn a_like_lifts_the_artist_more_than_a_play_and_a_skip_lowers_it() {
    let (c, other) = (song(1, "Loved"), song(2, "Loved"));
    let after = |kind| score(&c, &[sig(kind, &other)]).total;
    assert!(
        after(SignalKind::Play)
            > score(&song(3, "Stranger"), &[sig(SignalKind::Play, &other)]).total
    );
    assert!(after(SignalKind::Like) > after(SignalKind::Play));
    assert!(after(SignalKind::Skip) < 0.0);
}

#[test]
fn penalises_a_song_played_a_moment_ago_and_forgives_it_over_time() {
    let c = song(1, "A");
    assert!(score(&c, &[play(&c, 0.0)]).repeat > 1.0);
    assert!(score(&c, &[play(&c, 30.0)]).repeat < 0.01);
}

#[test]
fn squash_keeps_the_sign_and_grows_slowly() {
    assert!(squash(-2.0) < 0.0 && squash(20.0) < 20.0 && squash(20.0) > squash(2.0));
    assert_eq!(squash(0.0), 0.0);
}

#[test]
fn ranks_best_first_drops_hidden_songs_and_breaks_ties_by_infohash() {
    let pool = [song(3, "Cold"), song(2, "Loved"), song(4, "Loved"), song(1, "Loved")];
    let p = profile(&[sig(SignalKind::Like, &song(99, "Loved")), sig(SignalKind::Hide, &pool[2])]);
    let out: Vec<_> = rank(&pool, &p, NOW).iter().map(|r| r.item.title.as_str()).collect();
    assert_eq!(out, ["Song 1", "Song 2", "Song 3"]);
}

// ---- variety ----

#[test]
fn keeps_at_most_n_songs_per_artist_in_order() {
    let list =
        [song(1, "A"), song(2, "A"), song(3, "A"), song(4, "B"), song(5, "a "), song(6, "B")];
    let out = |per, limit| -> Vec<u8> {
        diversify(&list, per, limit).iter().map(|c| c.title.as_bytes()[5] - b'0').collect()
    };
    assert_eq!(out(2, 10), [1, 2, 4, 6]);
    assert_eq!(out(1, 1), [1]);
    let nameless = [song(1, ""), song(2, ""), song(3, "  ")];
    assert_eq!(diversify(&nameless, 1, 5).len(), 3);
}

// ---- reasons ----

#[test]
fn reasons_state_only_what_the_profile_holds() {
    let c = song(1, "Cover Band");
    let reason = |signals: &[SignalKind]| {
        let signals: Vec<_> = signals.iter().map(|k| sig(*k, &song(9, "Cover Band"))).collect();
        reason_for(&c, &profile(&signals))
    };
    use SignalKind::{Like, Play, Skip};
    assert_eq!(reason(&[]), "");
    assert_eq!(reason(&[Play]), "You played a song by Cover Band");
    assert_eq!(reason(&[Play, Play, Play]), "You've played Cover Band 3 times");
    assert_eq!(reason(&[Play, Play, Like]), "You liked a song by Cover Band");
    assert_eq!(reason(&[Skip]), "", "a skip is not a reason to recommend");
    let nobody = profile(&[]);
    assert_eq!(reason_for(&shared(1, "X", 3), &nobody), "Shared by 3 people");
    assert_eq!(reason_for(&shared(1, "X", 1), &nobody), "");
    let here = Candidate { on_device: true, ..song(1, "X") };
    assert_eq!(reason_for(&here, &nobody), "On this device");
}

// ---- shelves ----

#[test]
fn a_new_listener_gets_only_what_the_swarm_shares_most() {
    let pool = [shared(1, "A", 3), shared(2, "B", 5), song(3, "C")];
    let s = build_sections(&pool, &profile(&[]), NOW);
    assert_eq!(s.len(), 1);
    assert_eq!(titles(&s, SectionId::PopularInSwarm), ["Song 2", "Song 1"]);
    assert_eq!(s[0].items[0].reason, "Shared by 5 people");
    assert!(build_sections(&pool[2..], &profile(&[]), NOW).is_empty());
}

#[test]
fn jump_back_in_lists_the_most_recent_first() {
    let pool = [song(1, "A"), song(2, "B"), song(3, "C")];
    let p = profile(&[play(&pool[0], 2.0), play(&pool[1], 1.0), play(&pool[2], 0.0)]);
    let s = build_sections(&pool, &p, NOW);
    assert_eq!(titles(&s, SectionId::JumpBackIn), ["Song 3", "Song 2", "Song 1"]);
}

#[test]
fn because_you_played_is_built_around_the_latest_play_and_never_repeats_it() {
    let seed = Candidate { title: "Art Tone".into(), ..song(1, "Cover Band") };
    let p = profile(&[play(&seed, 0.0)]);
    let pool = [seed, song(2, "Cover Band"), song(3, "cover  BAND"), song(4, "Stranger")];
    let s = build_sections(&pool, &p, NOW);
    assert_eq!(s[0].title, "Because you played Art Tone");
    assert_eq!(titles(&s, SectionId::BecauseYouPlayed), ["Song 2", "Song 3"]);
}

#[test]
fn more_from_artists_needs_real_affinity_and_stays_varied() {
    let mut pool = vec![song(99, "Loved"), song(98, "Other")];
    pool.extend((10..16).map(|n| song(n, "Loved")));
    pool.extend([song(30, "Other"), song(31, "Other"), song(40, "Stranger")]);
    let p = profile(&[play(&pool[0], 0.0), play(&pool[0], 0.0), play(&pool[1], 0.0)]);
    let s = build_sections(&pool, &p, NOW);
    let mut per_artist = HashMap::new();
    for shelf in s.iter().filter(|s| s.id == SectionId::MoreFromArtists) {
        for i in &shelf.items {
            *per_artist.entry(i.item.artist.as_str()).or_insert(0) += 1;
        }
    }
    assert!(!per_artist.is_empty() && per_artist.values().all(|n| *n <= Limits::PER_ARTIST));
    assert!(!per_artist.contains_key("Stranger"));
}

#[test]
fn drops_a_shelf_with_fewer_than_two_songs() {
    let pool = [song(1, "A")];
    assert!(build_sections(&pool, &profile(&[play(&pool[0], 0.0)]), NOW).is_empty());
}

// ---- what was learned ----

#[test]
fn top_artists_lists_who_you_lean_towards_with_real_counts() {
    let p = profile(&[
        play(&song(1, "Quiet"), 0.0),
        play(&song(2, "Loud"), 0.0),
        play(&song(3, " lOUD "), 0.0),
        sig(SignalKind::Like, &song(4, "Loud")),
        sig(SignalKind::Skip, &song(5, "Skipped")),
    ]);
    let top = top_artists(&p, 5);
    assert_eq!(top.iter().map(|a| a.name.as_str()).collect::<Vec<_>>(), ["Loud", "Quiet"]);
    assert_eq!((top[0].plays, top[0].likes), (2, 1));
    assert_eq!(top_artists(&p, 1).len(), 1);
    assert!(top_artists(&profile(&[]), 5).is_empty());
}

// ---- invariants ----

fn artist() -> impl Strategy<Value = String> {
    prop_oneof![Just("A"), Just("B"), Just("C"), Just("a "), Just("")].prop_map(String::from)
}

fn album() -> impl Strategy<Value = Option<String>> {
    prop_oneof![Just(Some("X")), Just(Some("Y")), Just(None), Just(Some(""))]
        .prop_map(|a| a.map(String::from))
}

fn signals() -> impl Strategy<Value = Vec<Signal>> {
    let kind = prop_oneof![
        Just(SignalKind::Play),
        Just(SignalKind::Like),
        Just(SignalKind::Skip),
        Just(SignalKind::Hide)
    ];
    let one = (kind, -1..400i32, 0..15u32, artist(), album());
    let one = one.prop_map(|(kind, days, n, artist, album)| Signal {
        kind,
        at: NOW - f64::from(days) * DAY_MS,
        infohash: hash(n),
        artist,
        album,
    });
    prop::collection::vec(one, 0..40)
}

fn pool() -> impl Strategy<Value = Vec<Candidate>> {
    let one = (artist(), album(), 0..=8u32, any::<bool>());
    prop::collection::vec(one, 0..15).prop_map(|v| {
        let make = |(n, (artist, album, sharers, on_device))| Candidate {
            artist,
            album,
            sharers,
            on_device,
            ..song(n, "")
        };
        (0..).zip(v).map(make).collect()
    })
}

type Shape = Vec<(SectionId, Vec<String>)>;

fn shape(pool: &[Candidate], signals: &[Signal]) -> Shape {
    let shelf = |s: Section| (s.id, s.items.iter().map(|i| i.item.infohash.clone()).collect());
    build_sections(pool, &profile(signals), NOW).into_iter().map(shelf).collect()
}

proptest! {
    #[test]
    fn a_song_is_in_one_shelf_and_a_hidden_one_in_none(pool in pool(), signals in signals()) {
        let p = profile(&signals);
        let mut seen = HashSet::new();
        for s in build_sections(&pool, &p, NOW) {
            let limit = match s.id {
                SectionId::JumpBackIn => Limits::JUMP_BACK_IN,
                SectionId::BecauseYouPlayed => Limits::BECAUSE,
                SectionId::MoreFromArtists => Limits::MORE_FROM_ARTISTS,
                SectionId::PopularInSwarm => Limits::POPULAR,
            };
            prop_assert!((MIN_SECTION_ITEMS..=limit).contains(&s.items.len()));
            for i in s.items {
                prop_assert!(seen.insert(i.item.infohash.clone()));
                prop_assert!(!p.hidden.contains(&i.item.infohash));
            }
        }
    }

    #[test]
    fn the_order_of_songs_and_signals_does_not_matter(
        (a, b) in pool().prop_flat_map(|p| (Just(p.clone()), Just(p).prop_shuffle())),
        (s, t) in signals().prop_flat_map(|s| (Just(s.clone()), Just(s).prop_shuffle())),
    ) {
        prop_assert_eq!(shape(&a, &s), shape(&b, &t));
    }

    #[test]
    fn liking_never_lowers_an_artist_and_skipping_never_raises_one(
        pool in pool(), signals in signals(), n in 15..30u32,
    ) {
        for c in &pool {
            let with = |kind| {
                let extra = Signal { infohash: hash(n), ..sig(kind, c) };
                score(c, &[signals.clone(), vec![extra]].concat()).total
            };
            let base = score(c, &signals).total;
            prop_assert!(base.is_finite());
            prop_assert!(with(SignalKind::Like) >= base - 1e-9);
            prop_assert!(with(SignalKind::Skip) <= base + 1e-9);
        }
    }
}
