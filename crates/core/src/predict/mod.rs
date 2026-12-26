//! Guessing the next song on this device, and when a guess may spend the listener's data.

mod next_song;
mod prefetch_policy;

pub use next_song::{
    Confidence, DEFAULT_MAX_GAP_MS, NextSongModel, PlayEvent, Prediction, confident_prediction,
    predict_next,
};
pub use prefetch_policy::{
    PrefetchChoice, PrefetchRefusal, choose_predicted_prefetch, predictive_prefetch_allowed,
};
