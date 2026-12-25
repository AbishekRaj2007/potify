//! `swarmplay seed`: the always-on seeder. It holds the publisher's library, so the swarm is never empty.
//!
//! Browsers can only talk WebRTC, so that is all it speaks:
//!
//! 1. `announce` tells each tracker which songs are here. When a listener wants one, the tracker passes on
//!    the listener's connection offer.
//! 2. `rtc` answers the offer and opens a data channel to the listener.
//! 3. `peer` sends the song over it, with the BitTorrent messages of `wire`.
//!
//! It only answers offers and never makes its own. A listener sends offers with every announce, so nothing
//! is lost, and a seeder with hundreds of songs does not hold hundreds of half-open connections.

pub mod announce;
pub mod library;
pub mod peer;
pub mod rtc;
pub mod seeder;
pub mod wire;
