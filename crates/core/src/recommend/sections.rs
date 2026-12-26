use std::{cmp::Reverse, collections::HashSet};

use super::{
    Candidate,
    diversify::diversify,
    explain::reason_for,
    keys::{album_key, norm_key},
    profile::Profile,
    score::rank,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SectionId {
    JumpBackIn,
    BecauseYouPlayed,
    MoreFromArtists,
    PopularInSwarm,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Suggestion<'a> {
    pub item: &'a Candidate,
    /// The honest "why this" line. Empty when there is nothing worth saying.
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Section<'a> {
    pub id: SectionId,
    pub title: String,
    pub items: Vec<Suggestion<'a>>,
}

/// A shelf of one song looks broken, so a section needs at least this many.
pub const MIN_SECTION_ITEMS: usize = 2;

/// The longest each shelf can be.
pub struct Limits;
impl Limits {
    pub const JUMP_BACK_IN: usize = 8;
    pub const BECAUSE: usize = 8;
    pub const MORE_FROM_ARTISTS: usize = 12;
    pub const POPULAR: usize = 12;
    pub const PER_ARTIST: usize = 2;
}

/// Shelves being built. A song goes to the first shelf that wants it.
struct Shelves<'a, 'p> {
    profile: &'p Profile,
    used: HashSet<&'a str>,
    out: Vec<Section<'a>>,
}

impl<'a> Shelves<'a, '_> {
    fn add(&mut self, id: SectionId, title: String, items: Vec<&'a Candidate>) {
        if items.len() < MIN_SECTION_ITEMS {
            return;
        }
        self.used.extend(items.iter().map(|c| c.infohash.as_str()));
        let items = items
            .into_iter()
            .map(|item| Suggestion { item, reason: reason_for(item, self.profile) })
            .collect();
        self.out.push(Section { id, title, items });
    }

    fn is_free(&self, c: &Candidate) -> bool {
        !self.used.contains(c.infohash.as_str())
    }
}

/// Build the Home shelves. A song appears in at most one shelf and a hidden one in none. A new listener gets
/// only the swarm's popular songs: with no history there is nothing personal to say yet.
pub fn build_sections<'a>(candidates: &'a [Candidate], p: &Profile, now: f64) -> Vec<Section<'a>> {
    let mut seen = HashSet::new();
    let pool: Vec<&Candidate> = candidates
        .iter()
        .filter(|c| !p.hidden.contains(&c.infohash) && seen.insert(c.infohash.as_str()))
        .collect();
    let mut shelves = Shelves { profile: p, used: HashSet::new(), out: Vec::new() };

    if p.signal_count > 0 {
        let mut recent: Vec<(f64, &Candidate)> =
            pool.iter().filter_map(|c| Some((*p.last_played.get(&c.infohash)?, *c))).collect();
        recent.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| a.1.infohash.cmp(&b.1.infohash)));
        let recent: Vec<&Candidate> = recent.into_iter().map(|(_, c)| c).collect();
        let seed = recent.first().copied();
        shelves.add(
            SectionId::JumpBackIn,
            "Jump back in".into(),
            recent.into_iter().take(Limits::JUMP_BACK_IN).collect(),
        );

        // The latest song you played, and what sits next to it: the same artist or album.
        if let Some(seed) = seed {
            let artist = norm_key(&seed.artist);
            let album = album_key(&seed.artist, seed.album.as_deref());
            let is_near = |c: &Candidate| {
                (!artist.is_empty() && norm_key(&c.artist) == artist)
                    || (!album.is_empty() && album_key(&c.artist, c.album.as_deref()) == album)
            };
            let near = pool
                .iter()
                .copied()
                .filter(|c| c.infohash != seed.infohash && shelves.is_free(c) && is_near(c));
            let near = rank(near, p, now).into_iter().map(|r| r.item).take(Limits::BECAUSE);
            shelves.add(
                SectionId::BecauseYouPlayed,
                format!("Because you played {}", seed.title),
                near.collect(),
            );
        }

        // Songs by artists you like that you have not just heard, kept varied.
        let free = pool.iter().copied().filter(|c| shelves.is_free(c));
        let liked = rank(free, p, now).into_iter().filter(|r| r.parts.taste > 0.0).map(|r| r.item);
        let varied = diversify(liked, Limits::PER_ARTIST, Limits::MORE_FROM_ARTISTS);
        shelves.add(SectionId::MoreFromArtists, "More from artists you play".into(), varied);
    }

    let mut popular: Vec<&Candidate> =
        pool.iter().copied().filter(|c| c.sharers >= 2 && shelves.is_free(c)).collect();
    popular.sort_by_key(|c| (Reverse(c.sharers), c.infohash.as_str()));
    popular.truncate(Limits::POPULAR);
    shelves.add(SectionId::PopularInSwarm, "Popular in the swarm".into(), popular);
    shelves.out
}
