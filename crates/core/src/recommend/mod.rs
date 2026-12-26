//! Recommendations, computed on this device from signals the listener created. Nothing here is sent
//! anywhere: a profile is rebuilt from the signals each time it is needed.

mod decay;
mod diversify;
mod explain;
mod keys;
mod profile;
mod score;
mod sections;
mod skip;
mod summary;

pub use decay::{DAY_MS, HALF_LIFE_MS, recency_weight};
pub use diversify::diversify;
pub use explain::reason_for;
pub use keys::{album_key, norm_key};
pub use profile::Profile;
pub use score::{Ranked, ScoreParts, rank, score_candidate, squash};
pub use sections::{Limits, MIN_SECTION_ITEMS, Section, SectionId, Suggestion, build_sections};
pub use skip::is_skip;
pub use summary::{ArtistTaste, top_artists};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SignalKind {
    /// A counted play (about 30 s of real audio).
    Play,
    /// The heart.
    Like,
    /// Moved on early.
    Skip,
    /// "Not interested".
    Hide,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Signal {
    pub kind: SignalKind,
    /// Milliseconds since the epoch.
    pub at: f64,
    pub infohash: String,
    pub artist: String,
    #[serde(default)]
    pub album: Option<String>,
}

/// What the recommender needs to know about a song it could suggest.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Candidate {
    pub infohash: String,
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    /// How many different people share it.
    pub sharers: u32,
    /// Already on this device, so it starts instantly.
    pub on_device: bool,
}
