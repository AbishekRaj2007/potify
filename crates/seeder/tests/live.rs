//! The seeder against a real WebRTC listener: tracker, offer, answer, data channel and BitTorrent messages.
//! Real browsers and WebTorrent were tried by hand (`docs/rust-port.md`), because they need Node.

use std::{fs, sync::Arc, time::Duration};

use bytes::{BufMut, Bytes, BytesMut};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use swarmplay_seeder::{
    live::{
        library::{Library, Song},
        rtc::choose_tls_library,
        seeder::Seeder,
        wire::{Block, handshake},
    },
    torrent::{Metainfo, make_torrent, sha1},
    tracker::start_tracker,
};
use tokio::{sync::mpsc, time::timeout};
use tokio_tungstenite::{connect_async, tungstenite::Message};
use webrtc::{
    api::APIBuilder,
    data_channel::RTCDataChannel,
    peer_connection::{RTCPeerConnection, sdp::session_description::RTCSessionDescription},
};

const BLOCK: usize = 16 * 1024;

/// A listener's side of the connection: what it received, as one stream.
struct Listener {
    /// Different for every listener, because the tracker delivers answers by it.
    peer_id: [u8; 20],
    connection: Arc<RTCPeerConnection>,
    channel: Arc<RTCDataChannel>,
    received: mpsc::UnboundedReceiver<Bytes>,
    buffer: BytesMut,
}

impl Listener {
    /// Ask the tracker for a seeder and connect to it.
    async fn connect(tracker: &str, meta: &Metainfo, number: u8) -> Self {
        let peer_id = [b'a' + number; 20];
        let connection =
            APIBuilder::new().build().new_peer_connection(Default::default()).await.unwrap();
        let channel = connection.create_data_channel("wire", None).await.unwrap();
        let (send, received) = mpsc::unbounded_channel();
        channel.on_message(Box::new(move |m| {
            let _ = send.send(m.data);
            Box::pin(async {})
        }));
        let (opened, mut open) = mpsc::channel(1);
        channel.on_open(Box::new(move || Box::pin(async move { opened.send(()).await.unwrap() })));

        let offer = connection.create_offer(None).await.unwrap();
        let mut gathered = connection.gathering_complete_promise().await;
        connection.set_local_description(offer).await.unwrap();
        let _ = gathered.recv().await;
        let sdp = connection.local_description().await.unwrap().sdp;

        let hash: String = meta.infohash.iter().map(|b| char::from(*b)).collect();
        // WebTorrent sends five offers too. The tracker hands them to as many peers, the seeder among them.
        let offer = json!({
            "offer": { "type": "offer", "sdp": sdp }, "offer_id": "12345678901234567890",
        });
        let announce = json!({
            "action": "announce", "info_hash": hash, "peer_id": str::from_utf8(&peer_id).unwrap(), "left": 1, "event": "started",
            "offers": vec![offer; 5],
        });
        // The seeder may still be on its way to the tracker, so ask again until it answers.
        let (mut ws, _) = connect_async(tracker).await.unwrap();
        let answer = loop {
            ws.send(Message::text(announce.to_string())).await.unwrap();
            let next = async {
                loop {
                    let m = ws.next().await.unwrap().unwrap();
                    let m: Value = serde_json::from_str(m.to_text().unwrap()).unwrap();
                    if let Some(sdp) = m["answer"]["sdp"].as_str() {
                        return sdp.to_owned();
                    }
                }
            };
            if let Ok(sdp) = timeout(Duration::from_secs(3), next).await {
                break sdp;
            }
        };
        let answer = RTCSessionDescription::answer(answer).unwrap();
        connection.set_remote_description(answer).await.unwrap();
        open.recv().await.unwrap();
        Self {
            peer_id,
            connection: Arc::new(connection),
            channel,
            received,
            buffer: BytesMut::new(),
        }
    }

    async fn read(&mut self, len: usize) -> Bytes {
        while self.buffer.len() < len {
            self.buffer.extend_from_slice(&self.received.recv().await.unwrap());
        }
        self.buffer.split_to(len).freeze()
    }

    /// The next message with this id. Others are skipped.
    async fn message(&mut self, id: u8) -> Bytes {
        loop {
            let len = u32::from_be_bytes(self.read(4).await[..].try_into().unwrap());
            let message = self.read(len as usize).await;
            if message.first() == Some(&id) {
                return message.slice(1..);
            }
        }
    }

    async fn download(&mut self, meta: &Metainfo) -> Vec<u8> {
        self.channel.send(&handshake(meta, &self.peer_id, false)).await.unwrap();
        assert_eq!(self.read(68).await[28..48], meta.infohash);
        self.message(5).await; // bitfield
        self.channel.send(&Bytes::from_static(&[0, 0, 0, 1, 2])).await.unwrap(); // interested
        self.message(1).await; // unchoke

        let blocks = (meta.length as usize).div_ceil(BLOCK);
        let per_piece = meta.piece_length as usize / BLOCK;
        for i in 0..blocks {
            let len = BLOCK.min(meta.length as usize - i * BLOCK);
            let mut request = BytesMut::new();
            request.put_u32(13);
            request.put_u8(6);
            request.put_u32((i / per_piece) as u32);
            request.put_u32((i % per_piece * BLOCK) as u32);
            request.put_u32(len as u32);
            self.channel.send(&request.freeze()).await.unwrap();
        }
        let mut data = vec![0; meta.length as usize];
        for _ in 0..blocks {
            let m = self.message(7).await;
            let number = |at: usize| u32::from_be_bytes(m[at..at + 4].try_into().unwrap());
            let block = Block { piece: number(0), offset: number(4), len: m.len() as u32 - 8 };
            let at = block.position(meta).unwrap() as usize;
            data[at..at + m.len() - 8].copy_from_slice(&m[8..]);
        }
        data
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn listeners_download_a_song_over_webrtc() {
    choose_tls_library();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("song.m4a");
    let mut data: Vec<u8> = Vec::new();
    while data.len() < 5_000_000 {
        data.extend(sha1(&data.len().to_be_bytes()));
    }
    fs::write(&path, &data).unwrap();
    let meta = Metainfo::parse(&make_torrent("song.m4a", &data, &[], &[])).unwrap();
    let library = Library::from([(meta.infohash, Arc::new(Song { meta: meta.clone(), path }))]);

    let tracker = format!("ws://{}", start_tracker("127.0.0.1:0").await.unwrap());
    let seeder = Arc::new(Seeder::new(library, vec![tracker.clone()], None, &[]));
    let running = tokio::spawn(seeder.clone().run());

    let listen = async |number| {
        let mut l = Listener::connect(&tracker, &meta, number).await;
        let got = l.download(&meta).await;
        l.connection.close().await.unwrap();
        assert!(meta.matches(&got));
    };
    let all = async { tokio::join!(listen(0), listen(1), listen(2)) };
    timeout(Duration::from_secs(60), all).await.expect("the downloads finish");
    assert_eq!((seeder.served(), seeder.uploaded()), (3, 3 * data.len() as u64));
    running.abort();
}
