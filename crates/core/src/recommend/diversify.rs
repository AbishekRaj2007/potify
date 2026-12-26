use std::collections::HashMap;

use super::{Candidate, keys::norm_key};

/// Ten songs by the one artist you play most is your library, not a recommendation. This walks the list best
/// first and keeps at most `max_per_artist` songs per artist, up to `limit` in all. Songs with no artist
/// name are never grouped: nothing says they are by the same person.
pub fn diversify<'a>(
    ranked: impl IntoIterator<Item = &'a Candidate>,
    max_per_artist: usize,
    limit: usize,
) -> Vec<&'a Candidate> {
    let mut taken: HashMap<String, usize> = HashMap::new();
    let room = |c: &&Candidate| {
        let artist = norm_key(&c.artist);
        if artist.is_empty() {
            return true;
        }
        let n = taken.entry(artist).or_default();
        *n += 1;
        *n <= max_per_artist
    };
    ranked.into_iter().filter(room).take(limit).collect()
}
