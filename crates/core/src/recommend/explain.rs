use super::{Candidate, keys::norm_key, profile::Profile};

/// The one honest line under a suggestion: what in your history, or the swarm, made it appear. It states
/// only facts the profile holds and is empty when there is no reason worth giving.
pub fn reason_for(c: &Candidate, p: &Profile) -> String {
    let artist = norm_key(&c.artist);
    if p.artist_likes.contains_key(&artist) {
        return format!("You liked a song by {}", c.artist);
    }
    match p.artist_plays.get(&artist) {
        Some(1) => return format!("You played a song by {}", c.artist),
        Some(n) => return format!("You've played {} {n} times", c.artist),
        None => {}
    }
    if c.sharers >= 2 {
        format!("Shared by {} people", c.sharers)
    } else if c.on_device {
        "On this device".into()
    } else {
        String::new()
    }
}
