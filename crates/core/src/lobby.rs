//! The "nearby" lobby: devices that share a network meet in a room named after that network's public
//! address, and pass each other signed catalogs.
//!
//! This module does no I/O. The caller owns the connections and reports what happens on them, so the same
//! code runs over a WebTorrent wire, a WebRTC data channel or a test.

use std::collections::{BTreeMap, VecDeque};

use serde_json::{Value, json};
use thiserror::Error;

use crate::{hash::sha256_hex, js};

/// Name of the WebTorrent wire extension.
pub const LOBBY_EXT: &str = "swarmplay_lobby";
pub const LOBBY_MAX_MESSAGE_BYTES: usize = 300_000;
/// Well under a wire's message limit.
const CHUNK_BYTES: usize = 12 * 1024;
/// `[message id u32][index u16][count u16]`, big-endian.
const HEADER_BYTES: usize = 8;
/// Half-finished messages kept per peer.
const MAX_PENDING: usize = 3;

/// A song bigger than this is refused from a WebRTC peer. The SHA-256 check runs on whatever arrives.
pub const RTC_MAX_FILE_BYTES: u64 = 60 * 1024 * 1024;
/// Application id of the rooms on public relays.
pub const RTC_APP_ID: &str = "swarmplay-v1";

/// Room id: a hash of the network's public address. Devices behind the same router share a public IPv4
/// address, so they derive the same id. It is hashed so that the address itself is never published, though a
/// hash of an IPv4 address can still be guessed by brute force.
pub fn room_id_from_address(address: &str) -> String {
    let mut id = sha256_hex(format!("swarmplay-lobby-v1:{}", js::trim(address)));
    id.truncate(32);
    id
}

pub fn lobby_torrent_name(room_id: &str) -> String {
    format!("swarmplay-lobby-{room_id}")
}

/// One room per song. Only devices that hold or want it join, so a room stays small.
pub fn song_room_id(infohash: &str) -> String {
    format!("song:{}", infohash.to_lowercase())
}

/// One room per network, used to trade signed catalogs.
pub fn lobby_room_id(room_id: &str) -> String {
    format!("lobby:{room_id}")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
#[error("lobby message too large")]
pub struct MessageTooLarge;

/// Cut a message into chunks that fit a wire.
pub fn frame_message(message_id: u32, payload: &[u8]) -> Result<Vec<Vec<u8>>, MessageTooLarge> {
    if payload.len() > LOBBY_MAX_MESSAGE_BYTES {
        return Err(MessageTooLarge);
    }
    let count = payload.len().div_ceil(CHUNK_BYTES).max(1);
    let chunk = |i: usize| {
        let body = &payload[i * CHUNK_BYTES..payload.len().min((i + 1) * CHUNK_BYTES)];
        let (i, count) = ((i as u16).to_be_bytes(), (count as u16).to_be_bytes());
        [&message_id.to_be_bytes()[..], &i, &count, body].concat()
    };
    Ok((0..count).map(chunk).collect())
}

struct Pending {
    id: u32,
    parts: Vec<Option<Vec<u8>>>,
    bytes: usize,
}

/// Puts the chunks of one peer's messages back together. Peers are untrusted: sizes, counts and the number
/// of half-finished messages are capped, and malformed chunks are ignored.
#[derive(Default)]
pub struct Reassembler {
    /// Oldest first.
    pending: VecDeque<Pending>,
}

impl Reassembler {
    /// Add a chunk. Returns the whole message when this was its last missing piece.
    pub fn push(&mut self, chunk: &[u8]) -> Option<Vec<u8>> {
        let (header, body) = chunk.split_first_chunk::<HEADER_BYTES>()?;
        let [a, b, c, d, i1, i2, c1, c2] = *header;
        let id = u32::from_be_bytes([a, b, c, d]);
        let index = usize::from(u16::from_be_bytes([i1, i2]));
        let count = usize::from(u16::from_be_bytes([c1, c2]));
        let max_count = LOBBY_MAX_MESSAGE_BYTES.div_ceil(CHUNK_BYTES) + 1;
        if body.len() > CHUNK_BYTES || index >= count || count > max_count {
            return None;
        }
        let at = self.pending.iter().position(|m| m.id == id).unwrap_or_else(|| {
            if self.pending.len() >= MAX_PENDING {
                self.pending.pop_front();
            }
            self.pending.push_back(Pending { id, parts: vec![None; count], bytes: 0 });
            self.pending.len() - 1
        });
        let m = &mut self.pending[at];
        if m.parts.len() != count || m.parts[index].is_some() {
            return None;
        }
        m.bytes += body.len();
        if m.bytes > LOBBY_MAX_MESSAGE_BYTES {
            self.pending.remove(at);
            return None;
        }
        m.parts[index] = Some(body.to_vec());
        if m.parts.iter().any(Option::is_none) {
            return None;
        }
        let done = self.pending.remove(at)?;
        Some(done.parts.into_iter().flatten().flatten().collect())
    }
}

/// Speaks the lobby protocol with every connected peer. `P` is whatever the caller names a peer by.
///
/// Methods that need to send something return the chunks, and the caller writes them to the peer.
pub struct LobbyNode<P> {
    peers: BTreeMap<P, Reassembler>,
    next_message_id: u32,
}

impl<P: Ord + Clone> Default for LobbyNode<P> {
    fn default() -> Self {
        Self { peers: BTreeMap::new(), next_message_id: 0 }
    }
}

impl<P: Ord + Clone> LobbyNode<P> {
    pub fn peer_count(&self) -> usize {
        self.peers.len()
    }

    /// A peer connected. Returns the chunks that send it every catalog we hold.
    pub fn connected(&mut self, peer: P, catalogs: &[Value]) -> Vec<Vec<u8>> {
        self.peers.insert(peer, Reassembler::default());
        catalogs.iter().flat_map(|c| self.catalog_chunks(c)).collect()
    }

    pub fn disconnected(&mut self, peer: &P) {
        self.peers.remove(peer);
    }

    /// Bytes arrived from a peer. Returns a catalog when they complete one. It is untrusted: the caller must
    /// verify its signature. Malformed messages are ignored.
    pub fn received(&mut self, peer: &P, chunk: &[u8]) -> Option<Value> {
        let message = self.peers.get_mut(peer)?.push(chunk)?;
        let mut message: Value = serde_json::from_slice(&message).ok()?;
        (message["t"] == "catalog").then(|| message["m"].take())
    }

    /// Send a catalog to everyone, but not back to the peer it came from.
    pub fn broadcast(&mut self, catalog: &Value, except: Option<&P>) -> Vec<(P, Vec<Vec<u8>>)> {
        let chunks = self.catalog_chunks(catalog);
        let others = self.peers.keys().filter(|p| Some(*p) != except);
        others.map(|p| (p.clone(), chunks.clone())).collect()
    }

    fn catalog_chunks(&mut self, catalog: &Value) -> Vec<Vec<u8>> {
        let payload = json!({ "t": "catalog", "m": catalog }).to_string();
        self.next_message_id = self.next_message_id.wrapping_add(1);
        // One that is too big to share is skipped and never cut short.
        frame_message(self.next_message_id, payload.as_bytes()).unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use proptest::prelude::*;

    use super::*;

    fn bytes(n: usize) -> Vec<u8> {
        (0..n).map(|i| (i % 251) as u8).collect()
    }

    #[test]
    fn round_trips_messages_of_any_size_in_any_order() {
        for n in [0, 1, 100, 12_288, 12_289, 100_000, LOBBY_MAX_MESSAGE_BYTES] {
            let mut r = Reassembler::default();
            let chunks = frame_message(7, &bytes(n)).unwrap();
            let done: Vec<_> = chunks.iter().rev().filter_map(|c| r.push(c)).collect();
            assert_eq!(done, [bytes(n)]);
        }
    }

    #[test]
    fn caps_what_a_hostile_peer_can_make_us_hold() {
        assert_eq!(frame_message(1, &bytes(LOBBY_MAX_MESSAGE_BYTES + 1)), Err(MessageTooLarge));
        let mut r = Reassembler::default();
        for id in 1..=50 {
            assert_eq!(r.push(&frame_message(id, &bytes(30_000)).unwrap()[0]), None);
        }
        assert_eq!(r.pending.len(), MAX_PENDING);
        assert_eq!(r.push(&[0; 3]), None);
        let mut no_chunks = frame_message(99, &bytes(10)).unwrap().remove(0);
        no_chunks[6..8].fill(0);
        assert_eq!(r.push(&no_chunks), None);
    }

    #[test]
    fn a_network_always_gives_the_same_room() {
        let room = room_id_from_address("203.0.113.7");
        assert_eq!(room, room_id_from_address(" 203.0.113.7 "));
        assert_ne!(room, room_id_from_address("203.0.113.8"));
        assert!(room.len() == 32 && !room.contains("203"));
        // The same value the TypeScript core computes, or phones and this code would not meet.
        assert_eq!(room, "c93d9813082b698986d393b0abd77ced");
        assert_eq!(song_room_id("ABCDEF"), song_room_id("abcdef"));
        assert_ne!(song_room_id("ab"), lobby_room_id("ab"));
    }

    #[test]
    fn sends_known_catalogs_on_connect_and_delivers_them() {
        let songs: Vec<_> = (0..300).map(|i| json!({ "i": i, "t": "x".repeat(100) })).collect();
        let big = json!({ "manifest": { "tracks": songs }, "signature": "sig" });
        let (mut alice, mut bob) = (LobbyNode::default(), LobbyNode::default());
        bob.connected("alice", &[]);
        let sent = alice.connected("bob", std::slice::from_ref(&big));
        assert!(sent.len() > 1, "it needs several chunks");
        let got: Vec<_> = sent.iter().filter_map(|c| bob.received(&"alice", c)).collect();
        assert_eq!(got, [big]);
        alice.disconnected(&"bob");
        assert_eq!((alice.peer_count(), bob.peer_count()), (0, 1));
    }

    #[test]
    fn broadcasts_to_everyone_but_the_source() {
        let mut n = LobbyNode::default();
        for p in ["a", "b", "c"] {
            n.connected(p, &[]);
        }
        let to: Vec<_> = n.broadcast(&json!({}), Some(&"b")).into_iter().map(|(p, _)| p).collect();
        assert_eq!(to, ["a", "c"]);
        let huge = json!("x".repeat(LOBBY_MAX_MESSAGE_BYTES));
        assert!(n.broadcast(&huge, None).iter().all(|(_, chunks)| chunks.is_empty()));
    }

    #[test]
    fn ignores_malformed_messages_and_strangers() {
        let mut n = LobbyNode::default();
        n.connected("p", &[]);
        for junk in ["not json {{{", "[]", r#"{"t":"other"}"#] {
            let chunk = &frame_message(1, junk.as_bytes()).unwrap()[0];
            assert_eq!(n.received(&"p", chunk), None);
            assert_eq!(n.received(&"stranger", chunk), None);
        }
    }

    proptest! {
        #[test]
        fn never_panics_on_random_chunks(chunks in prop::collection::vec(prop::collection::vec(any::<u8>(), 0..40), 0..30)) {
            let mut r = Reassembler::default();
            for c in &chunks {
                r.push(c);
            }
            prop_assert!(r.pending.len() <= MAX_PENDING);
        }
    }
}
