use super::profile::Profile;

#[derive(Debug, Clone, PartialEq)]
pub struct ArtistTaste {
    pub name: String,
    /// The decayed score that ranking uses.
    pub score: f64,
    pub plays: u32,
    pub likes: u32,
}

/// What the device has learned, in words a person can check: the artists it leans towards, strongest first.
/// Ties are broken by name, so the list never jumps around.
pub fn top_artists(p: &Profile, limit: usize) -> Vec<ArtistTaste> {
    let mut out: Vec<ArtistTaste> = p
        .artists
        .iter()
        .filter(|(_, score)| **score > 0.0)
        .map(|(key, score)| ArtistTaste {
            name: p.artist_names.get(key).unwrap_or(key).clone(),
            score: *score,
            plays: p.artist_plays.get(key).copied().unwrap_or(0),
            likes: p.artist_likes.get(key).copied().unwrap_or(0),
        })
        .collect();
    out.sort_by(|a, b| b.score.total_cmp(&a.score).then_with(|| a.name.cmp(&b.name)));
    out.truncate(limit);
    out
}
