//! One connection to one WebSocket tracker, shared by every song. It announces the songs, hands over the
//! offers of listeners, and sends the answers back.

use std::time::Duration;

use anyhow::{Context, Result};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::{
    sync::mpsc,
    time::{Instant, sleep, sleep_until, timeout},
};
use tokio_tungstenite::{
    connect_async_with_config,
    tungstenite::{Message, protocol::WebSocketConfig},
};

const CONNECT: Duration = Duration::from_secs(20);
/// Trackers say how often to announce. We stay in these bounds.
const INTERVAL_S: (u64, u64) = (30, 600);
const DEFAULT_INTERVAL_S: u64 = 120;
const RETRY: (Duration, Duration) = (Duration::from_secs(5), Duration::from_secs(300));
const MAX_MESSAGE: usize = 1024 * 1024;

/// A listener wants a song.
#[derive(Debug)]
pub struct Offer {
    pub infohash: [u8; 20],
    pub sdp: String,
    pub reply: Reply,
}

/// How to send the answer to an offer.
#[derive(Debug)]
pub struct Reply {
    envelope: Value,
    tracker: mpsc::Sender<String>,
}

impl Reply {
    pub async fn send(mut self, sdp: &str) {
        self.envelope["answer"] = json!({ "type": "answer", "sdp": sdp });
        // If the tracker is gone, the listener makes a new offer later.
        let _ = self.tracker.send(self.envelope.to_string()).await;
    }
}

/// Trackers write bytes as characters 0 to 255.
fn to_binary(bytes: &[u8; 20]) -> String {
    bytes.iter().map(|b| char::from(*b)).collect()
}

fn from_binary(v: &Value) -> Option<[u8; 20]> {
    let bytes: Option<Vec<u8>> = v.as_str()?.chars().map(|c| u8::try_from(c).ok()).collect();
    bytes?.try_into().ok()
}

/// Stay connected to a tracker until the future is dropped. Offers go to `offers`, and are lost when nobody
/// takes them: a seeder that is busy should not collect more work.
pub async fn follow(url: &str, peer_id: [u8; 20], songs: &[[u8; 20]], offers: mpsc::Sender<Offer>) {
    let mut wait = RETRY.0;
    loop {
        let start = Instant::now();
        let ended = session(url, &peer_id, songs, &offers).await;
        if start.elapsed() > RETRY.1 {
            wait = RETRY.0; // it worked for a while, so this is a new problem
        }
        let why = ended.map_or_else(|e| format!("{e:#}"), |()| "it closed the connection".into());
        println!("[seeder] tracker {url}: {why}; trying again in {} s", wait.as_secs());
        sleep(wait).await;
        wait = (wait * 2).min(RETRY.1);
    }
}

async fn session(
    url: &str,
    peer_id: &[u8; 20],
    songs: &[[u8; 20]],
    offers: &mpsc::Sender<Offer>,
) -> Result<()> {
    let limits = WebSocketConfig::default().max_message_size(Some(MAX_MESSAGE));
    let connecting = connect_async_with_config(url, Some(limits), false);
    let (ws, _) = timeout(CONNECT, connecting).await.context("no answer")??;
    println!("[seeder] tracker {url}: connected");
    let (mut sink, mut stream) = ws.split();
    let (tracker, mut answers) = mpsc::channel::<String>(64);
    let mut interval_s = DEFAULT_INTERVAL_S;
    let mut event = Some("started");
    let mut next = Instant::now();
    loop {
        tokio::select! {
            () = sleep_until(next) => {
                for song in songs {
                    let mut announce = json!({
                        "action": "announce", "info_hash": to_binary(song), "peer_id": to_binary(peer_id),
                        "uploaded": 0, "downloaded": 0, "left": 0, "numwant": 0, "offers": [],
                    });
                    if let Some(event) = event {
                        announce["event"] = event.into();
                    }
                    sink.feed(Message::text(announce.to_string())).await?;
                }
                sink.flush().await?;
                event = None;
                next = Instant::now() + Duration::from_secs(interval_s);
            }
            Some(answer) = answers.recv() => sink.send(Message::text(answer)).await?,
            message = stream.next() => {
                let Some(message) = message else { return Ok(()) };
                let message = message?;
                let data = message.is_text() || message.is_binary();
                let text = message.to_text().ok().filter(|_| data);
                let Some(msg) = text.and_then(|t| serde_json::from_str::<Value>(t).ok()) else { continue };
                if let Some(s) = msg["interval"].as_u64() {
                    interval_s = s.clamp(INTERVAL_S.0, INTERVAL_S.1);
                }
                if let Some(offer) = read_offer(&msg, peer_id, &tracker) {
                    let _ = offers.try_send(offer);
                }
            }
        }
    }
}

fn read_offer(msg: &Value, me: &[u8; 20], tracker: &mpsc::Sender<String>) -> Option<Offer> {
    let sdp = msg["offer"]["sdp"].as_str()?.to_owned();
    let infohash = from_binary(&msg["info_hash"])?;
    let from = from_binary(&msg["peer_id"]).filter(|id| id != me)?;
    let envelope = json!({
        "action": "announce", "info_hash": to_binary(&infohash), "peer_id": to_binary(me),
        "to_peer_id": to_binary(&from), "offer_id": msg["offer_id"],
    });
    Some(Offer { infohash, sdp, reply: Reply { envelope, tracker: tracker.clone() } })
}

#[cfg(test)]
mod tests {
    use swarmplay_core::{hash::to_hex, scrape::scrape_tracker};
    use tokio_tungstenite::connect_async;

    use super::*;
    use crate::tracker::start_tracker;

    #[tokio::test]
    async fn announces_songs_and_answers_an_offer() {
        let url = format!("ws://{}", start_tracker("127.0.0.1:0").await.unwrap());
        let songs = [[0xab; 20], [0xcd; 20]];
        let (offers, mut wanted) = mpsc::channel(4);
        let seeder = {
            let url = url.clone();
            tokio::spawn(async move { follow(&url, [b's'; 20], &songs, offers).await })
        };
        // Wait until the tracker counts both songs.
        let hashes = songs.map(|s| to_hex(&s));
        loop {
            let counts = scrape_tracker(&url, &hashes, Duration::from_secs(5)).await;
            if hashes.iter().all(|h| counts.get(h) == Some(&1)) {
                break;
            }
            sleep(Duration::from_millis(20)).await;
        }

        let (mut ws, _) = connect_async(&url).await.unwrap();
        let listener = json!({
            "action": "announce", "info_hash": to_binary(&songs[1]), "peer_id": "l".repeat(20), "left": 1,
            "offers": [{ "offer": { "type": "offer", "sdp": "hello" }, "offer_id": "\u{1}\u{ff}" }],
        });
        ws.send(Message::text(listener.to_string())).await.unwrap();
        let offer = wanted.recv().await.unwrap();
        assert_eq!((offer.infohash, offer.sdp.as_str()), (songs[1], "hello"));
        offer.reply.send("hi").await;
        ws.next().await.unwrap().unwrap(); // the reply to the announce
        let answer = ws.next().await.unwrap().unwrap();
        let answer: Value = serde_json::from_str(answer.to_text().unwrap()).unwrap();
        assert_eq!(answer["answer"], json!({ "type": "answer", "sdp": "hi" }));
        assert_eq!(
            (&answer["offer_id"], &answer["peer_id"]),
            (&json!("\u{1}\u{ff}"), &json!("s".repeat(20)))
        );
        seeder.abort();
    }

    #[tokio::test]
    async fn a_secure_tracker_that_fails_is_an_error_and_not_a_crash() {
        crate::live::rtc::choose_tls_library();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("wss://{}", listener.local_addr().unwrap());
        let hang_up = async { drop(listener.accept().await) };
        let (offers, _) = mpsc::channel(1);
        let (ended, ()) = tokio::join!(session(&url, &[0; 20], &[], &offers), hang_up);
        assert!(ended.is_err());
    }

    #[test]
    fn ignores_messages_that_are_not_offers_for_us() {
        let (tracker, _) = mpsc::channel(1);
        let offer = json!({ "sdp": "x" });
        let me = [b's'; 20];
        for bad in [
            json!({ "action": "announce", "complete": 3 }),
            json!({ "offer": offer, "info_hash": "short", "peer_id": "l".repeat(20) }),
            json!({ "offer": offer, "info_hash": "€".repeat(20), "peer_id": "l".repeat(20) }),
            json!({ "offer": offer, "info_hash": "h".repeat(20), "peer_id": "s".repeat(20) }),
        ] {
            assert!(read_offer(&bad, &me, &tracker).is_none(), "{bad}");
        }
    }
}
