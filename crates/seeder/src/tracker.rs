//! Development tracker (`swarmplay tracker`): introduces WebRTC peers of the same torrent to each other over
//! WebSockets, with the protocol WebTorrent speaks. In production use public `wss://` trackers first.
//!
//! The TypeScript version also answers classic HTTP announces. Nothing in this project uses them.

use std::{
    collections::HashMap,
    hash::{BuildHasher, RandomState},
    net::SocketAddr,
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, Instant},
};

use anyhow::{Context, Result};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Map, Value, json};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::mpsc::{Sender, channel},
};
use tokio_tungstenite::{
    accept_async_with_config,
    tungstenite::{Message, protocol::WebSocketConfig},
};

/// How often clients should announce.
const INTERVAL_S: u64 = 120;
/// Offers handled per announce.
const MAX_OFFERS: usize = 82;
/// A peer that has not announced for this long is gone, even if its connection looks open.
const PEER_TTL: Duration = Duration::from_secs(20 * 60);
/// Messages waiting for one client. A client that does not read them loses the newest ones.
const OUTBOX: usize = 256;
/// An announce with its offers is a few dozen KB.
const MAX_MESSAGE: usize = 1024 * 1024;

type ClientId = u64;

struct Peer {
    client: ClientId,
    outbox: Sender<String>,
    complete: bool,
    seen: Instant,
}

/// Peers of one torrent by peer id. Ids and infohashes stay in the form they arrive in: strings of 20
/// characters, one per byte.
type Swarm = HashMap<String, Peer>;

#[derive(Default)]
struct Swarms(HashMap<String, Swarm>);

/// Is this 20 bytes, one per character?
fn is_id(v: &Value) -> bool {
    v.as_str().is_some_and(|s| s.chars().count() == 20 && s.chars().all(|c| c <= '\u{ff}'))
}

fn counts(swarm: Option<&Swarm>) -> (usize, usize) {
    let complete = swarm.map_or(0, |s| s.values().filter(|p| p.complete).count());
    (complete, swarm.map_or(0, HashMap::len) - complete)
}

impl Swarms {
    /// Handle one message. Returns the direct reply, if there is one.
    fn handle(&mut self, client: ClientId, outbox: &Sender<String>, text: &str) -> Option<Value> {
        let fail = |why: &str| Some(json!({ "failure reason": why }));
        let Ok(msg) = serde_json::from_str::<Value>(text) else {
            return fail("invalid JSON");
        };
        match msg["action"].as_str() {
            Some("announce") if !is_id(&msg["info_hash"]) => fail("invalid info_hash"),
            Some("announce") if !is_id(&msg["peer_id"]) => fail("invalid peer_id"),
            Some("announce") => self.announce(client, outbox, &msg),
            Some("scrape") => Some(self.scrape(&msg["info_hash"])),
            _ => fail("invalid action in WS request"),
        }
    }

    fn announce(
        &mut self,
        client: ClientId,
        outbox: &Sender<String>,
        msg: &Value,
    ) -> Option<Value> {
        let hash = msg["info_hash"].as_str()?;
        let id = msg["peer_id"].as_str()?;
        if msg["event"] == "stopped" {
            self.remove(hash, |peer_id, p| peer_id == id && p.client == client);
        } else {
            let swarm = self.0.entry(hash.to_owned()).or_default();
            swarm.retain(|_, p| p.seen.elapsed() < PEER_TTL);
            let peer = swarm.entry(id.to_owned()).or_insert_with(|| Peer {
                client,
                outbox: outbox.clone(),
                complete: false,
                seen: Instant::now(),
            });
            // Another connection that claims this id must not take over its messages.
            if peer.client == client {
                peer.seen = Instant::now();
                peer.complete |= msg["left"] == 0 || msg["event"] == "completed";
            }
        }
        let swarm = self.0.get(hash);

        if !msg["answer"].is_null() {
            // Pass an answer back to the peer that made the offer. It needs no reply.
            let to = msg["to_peer_id"].as_str().and_then(|to| swarm?.get(to));
            if let Some(peer) = to {
                let answer = json!({
                    "action": "announce", "answer": msg["answer"], "offer_id": msg["offer_id"],
                    "peer_id": id, "info_hash": hash,
                });
                let _ = peer.outbox.try_send(answer.to_string());
            }
            return None;
        }
        // Hand out the offers, one per peer, to other peers every time. Always choosing the same ones would
        // keep a listener from ever meeting the seeder.
        let mut others: Vec<(&String, &Peer)> =
            swarm.into_iter().flatten().filter(|(peer_id, _)| *peer_id != id).collect();
        let order = RandomState::new();
        others.sort_by_cached_key(|(peer_id, _)| order.hash_one(peer_id));
        let offers = msg["offers"].as_array().into_iter().flatten().take(MAX_OFFERS);
        for ((_, peer), offer) in others.into_iter().zip(offers) {
            let offer = json!({
                "action": "announce", "offer": offer["offer"], "offer_id": offer["offer_id"],
                "peer_id": id, "info_hash": hash,
            });
            let _ = peer.outbox.try_send(offer.to_string());
        }
        let (complete, incomplete) = counts(swarm);
        Some(json!({
            "action": "announce", "interval": INTERVAL_S, "info_hash": hash,
            "complete": complete, "incomplete": incomplete,
        }))
    }

    /// Counts for the torrents asked about, or for all of them.
    fn scrape(&self, wanted: &Value) -> Value {
        let hashes: Vec<&str> = match wanted {
            Value::String(h) => vec![h],
            Value::Array(list) => list.iter().filter_map(Value::as_str).collect(),
            _ => self.0.keys().map(String::as_str).collect(),
        };
        let row = |h: &str| {
            let (complete, incomplete) = counts(self.0.get(h));
            json!({ "complete": complete, "incomplete": incomplete, "downloaded": complete })
        };
        let files: Map<String, Value> =
            hashes.into_iter().map(|h| (h.to_owned(), row(h))).collect();
        json!({
            "action": "scrape", "files": files,
            "flags": { "min_request_interval": INTERVAL_S },
        })
    }

    fn remove(&mut self, hash: &str, gone: impl Fn(&str, &Peer) -> bool) {
        if let Some(swarm) = self.0.get_mut(hash) {
            swarm.retain(|id, p| !gone(id, p));
            if swarm.is_empty() {
                self.0.remove(hash);
            }
        }
    }

    fn disconnected(&mut self, client: ClientId) {
        self.0.retain(|_, swarm| {
            swarm.retain(|_, p| p.client != client);
            !swarm.is_empty()
        });
    }
}

fn lock(s: &Mutex<Swarms>) -> MutexGuard<'_, Swarms> {
    s.lock().unwrap_or_else(|e| e.into_inner())
}

/// Start the tracker in the background. Port 0 picks a free one. Returns the address it listens on.
pub async fn start_tracker(address: &str) -> Result<SocketAddr> {
    let listener =
        TcpListener::bind(address).await.with_context(|| format!("cannot listen on {address}"))?;
    let local = listener.local_addr()?;
    let swarms = Arc::new(Mutex::new(Swarms::default()));
    tokio::spawn(async move {
        let mut client = 0;
        loop {
            client += 1;
            match listener.accept().await {
                Ok((tcp, _)) => drop(tokio::spawn(serve(tcp, client, swarms.clone()))),
                // For example out of file handles: wait for some to be freed.
                Err(_) => tokio::time::sleep(Duration::from_millis(100)).await,
            }
        }
    });
    Ok(local)
}

async fn serve(tcp: TcpStream, client: ClientId, swarms: Arc<Mutex<Swarms>>) {
    let limits = WebSocketConfig::default().max_message_size(Some(MAX_MESSAGE));
    let Ok(ws) = accept_async_with_config(tcp, Some(limits)).await else { return };
    let (mut sink, mut stream) = ws.split();
    let (outbox, mut inbox) = channel::<String>(OUTBOX);
    let write = async {
        while let Some(text) = inbox.recv().await {
            if sink.send(Message::text(text)).await.is_err() {
                break;
            }
        }
    };
    let read = async {
        while let Some(Ok(message)) = stream.next().await {
            // Clients send text; some send the same JSON as binary.
            let data = message.is_text() || message.is_binary();
            if let Some(text) = message.to_text().ok().filter(|_| data) {
                let reply = lock(&swarms).handle(client, &outbox, text);
                if let Some(reply) = reply {
                    let _ = outbox.try_send(reply.to_string());
                }
            }
        }
    };
    tokio::select! {
        () = write => {}
        () = read => {}
    }
    lock(&swarms).disconnected(client);
}

#[cfg(test)]
mod tests {
    use tokio::sync::mpsc::Receiver;

    use super::*;

    const HASH: &str = "hhhhhhhhhhhhhhhhhhh\u{ff}";

    struct Client {
        id: ClientId,
        peer_id: String,
        outbox: Sender<String>,
        inbox: Receiver<String>,
    }

    impl Client {
        fn new(id: ClientId, name: char) -> Self {
            let (outbox, inbox) = channel(8);
            Self { id, peer_id: name.to_string().repeat(20), outbox, inbox }
        }

        fn send(&self, s: &mut Swarms, over: Value) -> Option<Value> {
            let mut msg = json!({ "action": "announce", "info_hash": HASH, "peer_id": self.peer_id, "left": 1 });
            msg.as_object_mut().unwrap().extend(over.as_object().unwrap().clone());
            s.handle(self.id, &self.outbox, &msg.to_string())
        }

        fn received(&mut self) -> Option<Value> {
            self.inbox.try_recv().ok().map(|m| serde_json::from_str(&m).unwrap())
        }
    }

    fn offer(id: &str) -> Value {
        json!({ "offers": [{ "offer": { "type": "offer", "sdp": "S" }, "offer_id": id }] })
    }

    #[test]
    fn passes_offers_and_answers_between_two_peers() {
        let mut s = Swarms::default();
        let (mut seeder, mut listener) = (Client::new(1, 's'), Client::new(2, 'l'));
        let reply = seeder.send(&mut s, json!({ "left": 0, "event": "started" })).unwrap();
        assert_eq!((&reply["complete"], &reply["incomplete"]), (&json!(1), &json!(0)));
        let reply = listener.send(&mut s, offer("o1")).unwrap();
        assert_eq!((&reply["complete"], &reply["incomplete"]), (&json!(1), &json!(1)));
        assert_eq!(listener.received(), None, "nobody gets their own offer");

        let got = seeder.received().unwrap();
        assert_eq!((&got["offer_id"], &got["offer"]["sdp"]), (&json!("o1"), &json!("S")));
        assert_eq!(got["peer_id"], listener.peer_id);
        let answer =
            json!({ "answer": { "sdp": "A" }, "offer_id": "o1", "to_peer_id": listener.peer_id });
        assert_eq!(seeder.send(&mut s, answer), None);
        let got = listener.received().unwrap();
        assert_eq!((&got["answer"]["sdp"], &got["offer_id"]), (&json!("A"), &json!("o1")));
    }

    #[test]
    fn repeated_offers_reach_every_peer() {
        let mut s = Swarms::default();
        let mut others: Vec<_> =
            (0..20).map(|i| Client::new(i, char::from(b'a' + i as u8))).collect();
        for o in &others {
            o.send(&mut s, json!({}));
        }
        let mut met = std::collections::HashSet::new();
        let listener = Client::new(99, 'z');
        for _ in 0..400 {
            listener.send(&mut s, offer("x"));
            met.extend(others.iter_mut().filter_map(|o| o.received().map(|_| o.id)));
        }
        assert_eq!(met.len(), 20);
    }

    #[test]
    fn counts_change_when_peers_finish_stop_or_disconnect() {
        let mut s = Swarms::default();
        let (a, b) = (Client::new(1, 'a'), Client::new(2, 'b'));
        a.send(&mut s, json!({}));
        b.send(&mut s, json!({}));
        a.send(&mut s, json!({ "event": "completed" }));
        let count = |s: &Swarms| {
            let r = s.scrape(&json!([HASH]))["files"][HASH].clone();
            (r["complete"].as_u64().unwrap(), r["incomplete"].as_u64().unwrap())
        };
        assert_eq!(count(&s), (1, 1));
        b.send(&mut s, json!({ "event": "stopped" }));
        assert_eq!(count(&s), (1, 0));
        s.disconnected(a.id);
        assert_eq!(count(&s), (0, 0));
        assert!(s.0.is_empty(), "empty swarms are forgotten");
    }

    #[test]
    fn a_stranger_cannot_take_over_a_peer_id() {
        let mut s = Swarms::default();
        let (mut real, mut fake) = (Client::new(1, 'a'), Client::new(2, 'a'));
        real.send(&mut s, json!({}));
        fake.send(&mut s, json!({ "event": "stopped" }));
        fake.send(&mut s, json!({ "left": 0 }));
        Client::new(3, 'c').send(&mut s, offer("x"));
        assert!(real.received().is_some() && fake.received().is_none());
        assert_eq!(counts(s.0.get(HASH)).0, 0);
    }

    #[test]
    fn refuses_malformed_requests() {
        let mut s = Swarms::default();
        let c = Client::new(1, 'a');
        for bad in
            ["not json", "{}", r#"{"action":"announce","info_hash":"short"}"#, r#"{"action":"x"}"#]
        {
            let reply = s.handle(1, &c.outbox, bad).unwrap();
            assert!(reply["failure reason"].is_string(), "{bad}");
        }
        assert!(
            c.send(&mut s, json!({ "peer_id": "€".repeat(20) })).unwrap()["failure reason"]
                .is_string()
        );
        assert!(s.0.is_empty());
    }

    #[tokio::test]
    async fn the_cores_scrape_reads_the_counts_over_a_real_socket() {
        let url = format!("ws://{}", start_tracker("127.0.0.1:0").await.unwrap());
        let hash = "ab".repeat(20);
        let binary = swarmplay_core::scrape::hex_to_binary(&hash).unwrap();
        let (mut ws, _) = tokio_tungstenite::connect_async(&url).await.unwrap();
        let announce = json!({ "action": "announce", "info_hash": binary, "peer_id": "p".repeat(20), "left": 0 });
        ws.send(Message::text(announce.to_string())).await.unwrap();
        ws.next().await.unwrap().unwrap();
        let limit = Duration::from_secs(5);
        let hashes = [hash.clone(), "cd".repeat(20)];
        let got = swarmplay_core::scrape::scrape_tracker(&url, &hashes, limit).await;
        assert_eq!((got[&hashes[0]], got[&hashes[1]]), (1, 0));
    }
}
