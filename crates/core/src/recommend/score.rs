use super::{
    Candidate,
    decay::{DAY_MS, recency_weight},
    keys::{album_key, norm_key},
    profile::Profile,
};

/// How much each part of the taste counts. An artist you play says the most, the exact song the least.
const W_ARTIST: f64 = 1.0;
const W_ALBUM: f64 = 0.6;
const W_SONG: f64 = 0.5;
const W_FAST_START: f64 = 0.5;
const W_REPEAT: f64 = 3.0;

/// A song you just heard should not be the first suggestion: its penalty halves every 3 days.
const REPEAT_HALF_LIFE_MS: f64 = 3.0 * DAY_MS;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ScoreParts {
    /// Liked artists, albums and songs push up; skipped or hidden ones push down.
    pub taste: f64,
    /// A penalty for a song played recently.
    pub repeat: f64,
    /// A small boost for songs that start sooner.
    pub fast_start: f64,
    pub total: f64,
    /// "Not interested": never suggested at all.
    pub excluded: bool,
}

/// Twenty plays should not count twenty times one play, so each score goes through a signed log. A negative
/// score stays negative.
pub fn squash(x: f64) -> f64 {
    libm::log1p(x.abs()).copysign(x)
}

pub fn score_candidate(c: &Candidate, p: &Profile, now: f64) -> ScoreParts {
    let known = |x: Option<&f64>| squash(x.copied().unwrap_or(0.0));
    let taste = W_ARTIST * known(p.artists.get(&norm_key(&c.artist)))
        + W_ALBUM * known(p.albums.get(&album_key(&c.artist, c.album.as_deref())))
        + W_SONG * known(p.songs.get(&c.infohash));
    let repeat = p
        .last_played
        .get(&c.infohash)
        .map_or(0.0, |last| W_REPEAT * recency_weight(now - last, REPEAT_HALF_LIFE_MS));
    // Five sharers is plenty: more would only let popular songs crowd out your taste.
    let spread = (libm::log1p(f64::from(c.sharers)) / libm::log(6.0)).min(1.0);
    let fast_start = W_FAST_START * (if c.on_device { 0.6 } else { 0.0 } + 0.4 * spread);
    ScoreParts {
        taste,
        repeat,
        fast_start,
        total: taste - repeat + fast_start,
        excluded: p.hidden.contains(&c.infohash),
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Ranked<'a> {
    pub item: &'a Candidate,
    pub parts: ScoreParts,
}

/// Best first, without songs marked "Not interested". Equal scores fall back to the infohash, so the same
/// input always gives the same order.
pub fn rank<'a>(
    items: impl IntoIterator<Item = &'a Candidate>,
    p: &Profile,
    now: f64,
) -> Vec<Ranked<'a>> {
    let mut out: Vec<Ranked> = items
        .into_iter()
        .map(|item| Ranked { item, parts: score_candidate(item, p, now) })
        .filter(|r| !r.parts.excluded)
        .collect();
    out.sort_by(|a, b| {
        b.parts.total.total_cmp(&a.parts.total).then_with(|| a.item.infohash.cmp(&b.item.infohash))
    });
    out
}
