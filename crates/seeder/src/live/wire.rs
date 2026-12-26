//! The BitTorrent peer protocol (BEP 3), and the part of the extension protocol (BEP 10) that hands out the
//! torrent's info to a peer that has only a magnet link (BEP 9). Only what a seeder needs.

use std::collections::HashSet;

use anyhow::{Result, bail, ensure};
use bytes::{Buf, BufMut, Bytes, BytesMut};

use crate::torrent::{Bencode, Metainfo};

const PROTOCOL: &[u8] = b"\x13BitTorrent protocol";
const HANDSHAKE_LEN: usize = 68;
/// The bit that announces the extension protocol: `reserved[5] & 0x10`.
const EXTENSIONS: [u8; 8] = [0, 0, 0, 0, 0, 0x10, 0, 0];
/// Nothing that a peer sends to a seeder is longer. A bitfield of this size covers a 500 GB file.
const MAX_MESSAGE: usize = 1024 * 1024;
/// WebTorrent asks for 16 KiB at a time. Larger requests are allowed up to here.
const MAX_BLOCK: u32 = 128 * 1024;
const METADATA_PIECE: usize = 16 * 1024;
/// The id under which peers send us metadata requests.
const OUR_METADATA_ID: u8 = 1;

/// Part of a piece.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Block {
    pub piece: u32,
    pub offset: u32,
    pub len: u32,
}

impl Block {
    /// Where it is in the file, if it is inside the torrent.
    pub fn position(self, meta: &Metainfo) -> Option<u64> {
        let start = u64::from(self.piece) * u64::from(meta.piece_length) + u64::from(self.offset);
        let fits = (1..=MAX_BLOCK).contains(&self.len)
            && u64::from(self.offset) + u64::from(self.len) <= u64::from(meta.piece_length)
            && start + u64::from(self.len) <= meta.length;
        fits.then_some(start)
    }

    /// The `piece` message up to the data, which follows it.
    pub fn header(self) -> BytesMut {
        let mut b = message(9 + self.len, 7);
        b.put_u32(self.piece);
        b.put_u32(self.offset);
        b
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Message {
    /// Always first. `extended`: the peer speaks the extension protocol.
    Handshake {
        infohash: [u8; 20],
        extended: bool,
    },
    /// The peer wants something.
    Interested,
    Have(u32),
    Bitfield(Bytes),
    Request(Block),
    Cancel(Block),
    Extended {
        id: u8,
        payload: Bytes,
    },
    /// Nothing that a seeder acts on.
    Other,
}

/// Cuts a stream of bytes into messages. A data channel may split or join them anywhere.
#[derive(Default)]
pub struct Decoder {
    buffer: BytesMut,
    greeted: bool,
}

impl Decoder {
    pub fn push(&mut self, data: &[u8]) {
        self.buffer.extend_from_slice(data);
    }

    /// The next whole message. An error means that the peer does not speak the protocol.
    pub fn next_message(&mut self) -> Result<Option<Message>> {
        if !self.greeted {
            let known = self.buffer.len().min(PROTOCOL.len());
            ensure!(self.buffer[..known] == PROTOCOL[..known], "not a BitTorrent peer");
            if self.buffer.len() < HANDSHAKE_LEN {
                return Ok(None);
            }
            self.greeted = true;
            let mut b = self.buffer.split_to(HANDSHAKE_LEN);
            b.advance(PROTOCOL.len());
            let extended = b[5] & EXTENSIONS[5] != 0;
            let infohash = b[8..28].try_into()?;
            return Ok(Some(Message::Handshake { infohash, extended }));
        }
        let Some(len) = self.buffer.first_chunk::<4>().map(|n| u32::from_be_bytes(*n) as usize)
        else {
            return Ok(None);
        };
        ensure!(len <= MAX_MESSAGE, "a message of {len} bytes is too long");
        if self.buffer.len() < 4 + len {
            return Ok(None);
        }
        let mut b = self.buffer.split_to(4 + len).freeze();
        b.advance(4);
        if b.is_empty() {
            return Ok(Some(Message::Other)); // keep-alive
        }
        let id = b.get_u8();
        let block = |mut b: Bytes| {
            ensure!(b.len() == 12, "a request must have 12 bytes");
            Ok(Block { piece: b.get_u32(), offset: b.get_u32(), len: b.get_u32() })
        };
        Ok(Some(match id {
            2 => Message::Interested,
            4 if b.len() == 4 => Message::Have(b.get_u32()),
            5 => Message::Bitfield(b),
            6 => Message::Request(block(b)?),
            8 => Message::Cancel(block(b)?),
            20 if !b.is_empty() => Message::Extended { id: b.get_u8(), payload: b },
            _ => Message::Other,
        }))
    }
}

/// The start of a message: length, then id.
fn message(len: u32, id: u8) -> BytesMut {
    let mut b = BytesMut::new();
    b.put_u32(len);
    b.put_u8(id);
    b
}

/// What we say first.
pub fn handshake(meta: &Metainfo, peer_id: &[u8; 20], extended: bool) -> Bytes {
    let mut b = BytesMut::from(PROTOCOL);
    b.put_slice(if extended { &EXTENSIONS } else { &[0; 8] });
    b.put_slice(&meta.infohash);
    b.put_slice(peer_id);
    if extended {
        let hello = format!(
            "d1:md11:ut_metadatai{OUR_METADATA_ID}ee13:metadata_sizei{}ee",
            meta.info.len()
        );
        b.put(message(2 + hello.len() as u32, 20));
        b.put_u8(0);
        b.put_slice(hello.as_bytes());
    }
    b.freeze()
}

/// "I have every piece."
pub fn full_bitfield(meta: &Metainfo) -> Bytes {
    let pieces = meta.pieces.len();
    let mut field = vec![0xff; pieces.div_ceil(8)];
    if let Some(last) = field.last_mut().filter(|_| !pieces.is_multiple_of(8)) {
        *last <<= 8 - pieces % 8; // the unused bits must be 0
    }
    let mut b = message(1 + field.len() as u32, 5);
    b.put_slice(&field);
    b.freeze()
}

/// "You may ask for pieces."
pub fn unchoke() -> Bytes {
    message(1, 1).freeze()
}

/// Hands out the info dictionary in parts.
#[derive(Default)]
pub struct MetadataExchange {
    /// The id the peer wants our answers to have.
    their_id: Option<u8>,
}

impl MetadataExchange {
    /// The answer to an extension message, if it needs one.
    pub fn answer(&mut self, meta: &Metainfo, id: u8, payload: &[u8]) -> Option<Bytes> {
        let (msg, _) = Bencode::decode(payload).ok()?;
        if id == 0 {
            let wanted = msg.get("m")?.get("ut_metadata")?.as_int()?;
            self.their_id = u8::try_from(wanted).ok().filter(|id| *id > 0);
            return None;
        }
        if id != OUR_METADATA_ID || msg.get("msg_type")?.as_int()? != 0 {
            return None;
        }
        let piece = usize::try_from(msg.get("piece")?.as_int()?).ok()?;
        let part = meta.info.chunks(METADATA_PIECE).nth(piece)?;
        let head = format!("d8:msg_typei1e5:piecei{piece}e10:total_sizei{}ee", meta.info.len());
        let mut b = message((2 + head.len() + part.len()) as u32, 20);
        b.put_u8(self.their_id?);
        b.put_slice(head.as_bytes());
        b.put_slice(part);
        Some(b.freeze())
    }
}

/// Which pieces the peer has, to notice when it has them all.
pub struct PeerPieces {
    have: HashSet<u32>,
    total: usize,
}

impl PeerPieces {
    pub fn new(total: usize) -> Self {
        Self { have: HashSet::new(), total }
    }

    pub fn add(&mut self, piece: u32) -> Result<()> {
        if piece as usize >= self.total {
            bail!("piece {piece} does not exist");
        }
        self.have.insert(piece);
        Ok(())
    }

    pub fn add_field(&mut self, field: &[u8]) -> Result<()> {
        ensure!(field.len() == self.total.div_ceil(8), "a bitfield of the wrong length");
        let set = |p: &u32| field[*p as usize / 8] & (0x80 >> (p % 8)) != 0;
        self.have.extend((0..self.total as u32).filter(set));
        Ok(())
    }

    pub fn complete(&self) -> bool {
        self.have.len() == self.total
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::torrent::make_torrent;

    fn meta(len: usize) -> Metainfo {
        Metainfo::parse(&make_torrent("s.m4a", &vec![1; len], &[], &[])).unwrap()
    }

    /// Decode everything, with the stream cut into parts of `cut` bytes.
    fn decode(data: &[u8], cut: usize) -> Result<Vec<Message>> {
        let (mut d, mut out) = (Decoder::default(), Vec::new());
        for part in data.chunks(cut) {
            d.push(part);
            while let Some(m) = d.next_message()? {
                out.push(m);
            }
        }
        Ok(out)
    }

    #[test]
    fn reads_what_we_write_however_it_is_cut() {
        let meta = meta(600_000); // 10 pieces
        let hello = handshake(&meta, b"-SP0100-abcdefghijkl", true);
        let bytes = [hello, full_bitfield(&meta), unchoke()].concat();
        for cut in [1, 7, 68, 1000] {
            let got = decode(&bytes, cut).unwrap();
            assert_eq!(got[0], Message::Handshake { infohash: meta.infohash, extended: true });
            assert!(matches!(&got[1], Message::Extended { id: 0, .. }));
            assert_eq!(got[2], Message::Bitfield(Bytes::from_static(&[0xff, 0xc0])));
            assert_eq!((got.len(), &got[3]), (4, &Message::Other));
        }
        assert_eq!(decode(&handshake(&meta, &[b'x'; 20], false), 9).unwrap().len(), 1);
    }

    #[test]
    fn reads_requests_and_refuses_nonsense() {
        let start = handshake(&meta(10), &[0; 20], false);
        let after = |tail: &[u8]| decode(&[&start[..], tail].concat(), 5);
        let request = [0, 0, 0, 13, 6, 0, 0, 0, 1, 0, 0, 0x40, 0, 0, 0, 0x40, 0];
        let block = Block { piece: 1, offset: 16384, len: 16384 };
        assert_eq!(after(&request).unwrap()[1], Message::Request(block));
        assert_eq!(after(&[0, 0, 0, 0]).unwrap()[1], Message::Other);
        assert_eq!(after(&[0, 0, 0, 1, 2]).unwrap()[1], Message::Interested);
        assert!(after(&[0xff, 0, 0, 0]).is_err(), "too long");
        assert!(after(&[0, 0, 0, 2, 6, 1]).is_err(), "a short request");
        assert!(decode(b"GET / HTTP/1.1", 3).is_err());
    }

    #[test]
    fn blocks_must_be_inside_the_file() {
        let meta = meta(100_000); // the second piece has 34464 bytes
        let at = |piece, offset, len| Block { piece, offset, len }.position(&meta);
        assert_eq!(at(0, 16384, 16384), Some(16384));
        assert_eq!(at(1, 32768, 1696), Some(98_304));
        for bad in [
            (1, 32768, 1697),
            (2, 0, 1),
            (0, 60_000, 6000),
            (0, 0, 0),
            (u32::MAX, u32::MAX, u32::MAX),
        ] {
            assert_eq!(at(bad.0, bad.1, bad.2), None, "{bad:?}");
        }
    }

    #[test]
    fn hands_out_the_info_in_parts() {
        let meta = meta(70_000_000); // 1069 pieces: the info has more than 16 KiB
        let mut x = MetadataExchange::default();
        assert_eq!(
            x.answer(&meta, 1, b"d8:msg_typei0e5:piecei0ee"),
            None,
            "no id to answer with yet"
        );
        assert_eq!(x.answer(&meta, 0, b"d1:md11:ut_metadatai3eee"), None);
        let mut info = Vec::new();
        for piece in 0..2 {
            let ask = format!("d8:msg_typei0e5:piecei{piece}ee");
            let mut b = x.answer(&meta, 1, ask.as_bytes()).unwrap();
            assert_eq!(b.get_u32() as usize, b.len());
            assert_eq!((b.get_u8(), b.get_u8()), (20, 3));
            let (_, data) = Bencode::decode(&b).unwrap();
            info.extend_from_slice(data);
        }
        assert_eq!(info, meta.info);
        assert_eq!(x.answer(&meta, 1, b"d8:msg_typei0e5:piecei2ee"), None);
        assert_eq!(x.answer(&meta, 1, b"junk"), None);
    }

    #[test]
    fn notices_a_peer_that_has_everything() {
        let mut p = PeerPieces::new(10);
        p.add_field(&[0xff, 0x80]).unwrap();
        assert!(!p.complete());
        p.add(9).unwrap();
        assert!(p.complete());
        assert!(p.add(10).is_err() && p.add_field(&[0xff]).is_err());
    }
}
