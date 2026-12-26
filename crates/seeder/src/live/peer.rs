//! One listener: read what it asks for, send it. This side knows nothing of WebRTC, only a stream of bytes in
//! each direction.

use std::{
    collections::VecDeque,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering::Relaxed},
    },
    time::Duration,
};

use anyhow::{Context, Result, ensure};
use bytes::Bytes;
use tokio::{
    fs::File,
    io::{AsyncReadExt, AsyncSeekExt, SeekFrom},
    sync::{Mutex, mpsc},
    time::{Instant, sleep_until, timeout},
};

use super::{
    library::Song,
    wire::{
        Block, Decoder, Message, MetadataExchange, PeerPieces, full_bitfield, handshake, unchoke,
    },
};

/// WebTorrent sends something at least every 55 s, so a peer this quiet is gone.
const IDLE: Duration = Duration::from_secs(180);
/// A peer that has the whole song may still be reading its statistics of this connection, so do not hang up
/// at once.
const LINGER: Duration = Duration::from_secs(10);
/// Requests waiting for one peer. WebTorrent keeps a few hundred open on a fast connection.
const MAX_QUEUE: usize = 4096;

/// Shares the upload limit between all peers, and counts what was sent.
#[derive(Default)]
pub struct Uploads {
    /// Bytes per second.
    limit: Option<u64>,
    free_at: Mutex<Option<Instant>>,
    pub total: AtomicU64,
}

impl Uploads {
    pub fn new(limit: Option<u64>) -> Self {
        Self { limit, ..Self::default() }
    }

    /// Wait until `bytes` may be sent. Each caller books the time its bytes take, so everybody together
    /// stays at the limit.
    async fn book(&self, bytes: u64) {
        self.total.fetch_add(bytes, Relaxed);
        let Some(limit) = self.limit else { return };
        let start = {
            let mut free_at = self.free_at.lock().await;
            let start = free_at.unwrap_or_else(Instant::now).max(Instant::now());
            *free_at = Some(start + Duration::from_secs_f64(bytes as f64 / limit as f64));
            start
        };
        sleep_until(start).await;
    }
}

/// Serve a listener until it leaves, goes quiet or breaks the protocol (an error). One that has the whole song
/// is soon let go: a seeder has nothing for another seeder.
/// `outgoing` should have little room: a full one is what slows us down to the speed of the connection.
pub async fn serve_peer(
    song: Arc<Song>,
    peer_id: [u8; 20],
    uploads: &Uploads,
    mut incoming: mpsc::Receiver<Bytes>,
    outgoing: mpsc::Sender<Bytes>,
) -> Result<()> {
    let meta = &song.meta;
    let mut file = File::open(&song.path).await.context("cannot open the song")?;
    let mut decoder = Decoder::default();
    let mut metadata = MetadataExchange::default();
    let mut pieces = PeerPieces::new(meta.pieces.len());
    let mut queue: VecDeque<Block> = VecDeque::new();
    loop {
        let patience = if pieces.complete() { LINGER } else { IDLE };
        let received = tokio::select! {
            received = timeout(patience, incoming.recv()) => received.ok().flatten(),
            room = outgoing.reserve(), if !queue.is_empty() => {
                let (Ok(room), Some(block)) = (room, queue.pop_front()) else { return Ok(()) };
                uploads.book(block.len.into()).await;
                room.send(read_block(&mut file, &song, block).await?);
                continue;
            }
        };
        let Some(data) = received else { return Ok(()) };
        decoder.push(&data);
        while let Some(message) = decoder.next_message()? {
            let reply = match message {
                Message::Handshake { infohash, extended } => {
                    ensure!(infohash == meta.infohash, "it wants another song");
                    if outgoing.send(handshake(meta, &peer_id, extended)).await.is_err() {
                        return Ok(());
                    }
                    // Not in one message with the handshake. WebTorrent starts to listen for the rest only
                    // after it has read the message with the handshake.
                    Some(full_bitfield(meta))
                }
                Message::Interested => Some(unchoke()),
                Message::Request(block) => {
                    ensure!(
                        block.position(meta).is_some(),
                        "it asked for a block that does not exist"
                    );
                    ensure!(queue.len() < MAX_QUEUE, "it asked for too much at once");
                    queue.push_back(block);
                    None
                }
                Message::Cancel(block) => {
                    queue.retain(|b| *b != block);
                    None
                }
                Message::Extended { id, payload } => metadata.answer(meta, id, &payload),
                Message::Have(piece) => pieces.add(piece).map(|()| None)?,
                Message::Bitfield(field) => pieces.add_field(&field).map(|()| None)?,
                Message::Other => None,
            };
            if let Some(reply) = reply
                && outgoing.send(reply).await.is_err()
            {
                return Ok(());
            }
        }
    }
}

async fn read_block(file: &mut File, song: &Song, block: Block) -> Result<Bytes> {
    let position = block.position(&song.meta).context("checked when it was queued")?;
    let mut message = block.header();
    let header = message.len();
    message.resize(header + block.len as usize, 0);
    file.seek(SeekFrom::Start(position)).await?;
    file.read_exact(&mut message[header..]).await.context("the song's file has changed")?;
    Ok(message.freeze())
}

#[cfg(test)]
mod tests {
    use bytes::{BufMut, BytesMut};
    use tokio::task::JoinHandle;

    use super::*;
    use crate::torrent::{Metainfo, make_torrent};

    struct Listener {
        song: Arc<Song>,
        to: mpsc::Sender<Bytes>,
        from: mpsc::Receiver<Bytes>,
        serving: JoinHandle<Result<()>>,
        _dir: tempfile::TempDir,
    }

    const SIZE: usize = 200_000;

    fn byte(i: usize) -> u8 {
        (i * 31 + i / 256) as u8
    }

    fn message(id: u8, numbers: &[u32]) -> Bytes {
        let mut b = BytesMut::new();
        b.put_u32(1 + 4 * numbers.len() as u32);
        b.put_u8(id);
        numbers.iter().for_each(|n| b.put_u32(*n));
        b.freeze()
    }

    impl Listener {
        async fn connect(limit: Option<u64>) -> Self {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("s.m4a");
            let data: Vec<u8> = (0..SIZE).map(byte).collect();
            std::fs::write(&path, &data).unwrap();
            let meta = Metainfo::parse(&make_torrent("s.m4a", &data, &[], &[])).unwrap();
            let song = Arc::new(Song { meta, path });
            let (to, incoming) = mpsc::channel(8);
            let (outgoing, from) = mpsc::channel(1);
            let served = song.clone();
            let serving = tokio::spawn(async move {
                serve_peer(served, [b's'; 20], &Uploads::new(limit), incoming, outgoing).await
            });
            Self { song, to, from, serving, _dir: dir }
        }

        async fn send(&self, data: Bytes) {
            self.to.send(data).await.unwrap();
        }

        async fn greet(&mut self) {
            self.send(handshake(&self.song.meta, &[b'l'; 20], false)).await;
            assert!(self.from.recv().await.unwrap().starts_with(b"\x13BitTorrent protocol"));
            assert_eq!(self.from.recv().await.unwrap(), full_bitfield(&self.song.meta));
            self.send(message(2, &[])).await;
            assert_eq!(self.from.recv().await.unwrap(), unchoke());
        }

        async fn error(self) -> String {
            self.serving.await.unwrap().unwrap_err().to_string()
        }
    }

    #[tokio::test]
    async fn sends_the_blocks_that_were_asked_for_and_not_the_cancelled_ones() {
        let mut l = Listener::connect(None).await;
        l.greet().await;
        let all = [
            message(6, &[1, 0, 16384]),
            message(6, &[1, 16384, 16384]),
            message(6, &[3, 0, 3392]),
            message(8, &[1, 16384, 16384]),
        ];
        l.send(Bytes::from(all.concat())).await;
        for (start, len) in [(65_536, 16_384), (196_608, 3_392)] {
            let got = l.from.recv().await.unwrap();
            assert_eq!(got.len(), 13 + len);
            assert!(got[13..].iter().enumerate().all(|(i, b)| *b == byte(start + i)));
        }
    }

    #[tokio::test(start_paused = true)]
    async fn lets_a_listener_go_soon_after_it_has_everything() {
        let mut l = Listener::connect(None).await;
        l.greet().await;
        for piece in 0..4 {
            l.send(message(4, &[piece])).await;
        }
        let start = Instant::now();
        l.serving.await.unwrap().unwrap();
        assert_eq!(start.elapsed(), LINGER);
    }

    #[tokio::test]
    async fn drops_a_peer_that_breaks_the_protocol() {
        let mut l = Listener::connect(None).await;
        l.greet().await;
        l.send(message(6, &[3, 0, 16384])).await;
        assert!(l.error().await.contains("does not exist"));
        let l = Listener::connect(None).await;
        let mut other = handshake(&l.song.meta, &[0; 20], false).to_vec();
        other[30] ^= 1;
        l.send(other.into()).await;
        assert!(l.error().await.contains("another song"));
    }

    #[tokio::test(start_paused = true)]
    async fn drops_a_peer_that_went_quiet() {
        let l = Listener::connect(None).await;
        let start = Instant::now();
        l.serving.await.unwrap().unwrap();
        assert_eq!(start.elapsed(), IDLE);
    }

    #[tokio::test(start_paused = true)]
    async fn all_peers_together_stay_at_the_upload_limit() {
        let uploads = Uploads::new(Some(100_000));
        let start = Instant::now();
        let peer = async || {
            for _ in 0..10 {
                uploads.book(16_384).await;
            }
        };
        tokio::join!(peer(), peer());
        // The last of the 20 blocks starts when the 19 before it are done.
        let expected = 19.0 * 0.16384;
        assert!((start.elapsed().as_secs_f64() - expected).abs() < 0.05);
        assert_eq!(uploads.total.load(Relaxed), 20 * 16_384);
    }
}
