//! A tiny in-memory Nostr relay for local development and tests (`swarmplay relay`). It does just what
//! Trystero needs to introduce peers: REQ, EVENT and CLOSE, with kind and `#x` tag filters. Events are not
//! stored and signatures are not checked, so this is never a production relay.

use std::{
    collections::HashMap,
    net::SocketAddr,
    sync::{Arc, Mutex, MutexGuard},
    time::Duration,
};

use anyhow::{Context, Result};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::mpsc::{Sender, channel},
};
use tokio_tungstenite::{accept_async, tungstenite::Message};

struct Client {
    outbox: Sender<String>,
    /// Filters by subscription id.
    subscriptions: HashMap<String, Vec<Value>>,
}

#[derive(Default)]
struct Relay {
    clients: HashMap<u64, Client>,
}

/// Does an event match a filter? A filter without a field accepts everything for it.
fn matches(filter: &Value, event: &Value) -> bool {
    let kind_ok = filter["kinds"].as_array().is_none_or(|kinds| kinds.contains(&event["kind"]));
    let mut tags = event["tags"].as_array().into_iter().flatten();
    let tag_ok = filter["#x"]
        .as_array()
        .is_none_or(|wanted| tags.any(|t| t[0] == "x" && wanted.contains(&t[1])));
    kind_ok && tag_ok
}

impl Relay {
    fn handle(&mut self, from: u64, text: &str) {
        let Ok(Value::Array(mut msg)) = serde_json::from_str(text) else { return };
        if msg.len() < 2 {
            return;
        }
        let reply = match (msg[0].as_str(), msg[1].as_str()) {
            (Some("REQ"), Some(id)) => {
                let id = id.to_owned();
                if let Some(c) = self.clients.get_mut(&from) {
                    c.subscriptions.insert(id.clone(), msg.split_off(2));
                }
                json!(["EOSE", id])
            }
            (Some("CLOSE"), Some(id)) => {
                if let Some(c) = self.clients.get_mut(&from) {
                    c.subscriptions.remove(id);
                }
                return;
            }
            (Some("EVENT"), None) if msg[1].is_object() => {
                let event = &msg[1];
                for c in self.clients.values() {
                    for (id, filters) in &c.subscriptions {
                        if filters.iter().any(|f| matches(f, event)) {
                            let _ = c.outbox.try_send(json!(["EVENT", id, event]).to_string());
                        }
                    }
                }
                json!(["OK", event["id"].as_str().unwrap_or_default(), true, ""])
            }
            _ => return,
        };
        if let Some(c) = self.clients.get(&from) {
            let _ = c.outbox.try_send(reply.to_string());
        }
    }
}

fn lock(r: &Mutex<Relay>) -> MutexGuard<'_, Relay> {
    r.lock().unwrap_or_else(|e| e.into_inner())
}

/// Start the relay in the background. Port 0 picks a free one. Returns the address it listens on.
pub async fn start_relay(address: &str) -> Result<SocketAddr> {
    let listener =
        TcpListener::bind(address).await.with_context(|| format!("cannot listen on {address}"))?;
    let local = listener.local_addr()?;
    let relay = Arc::new(Mutex::new(Relay::default()));
    tokio::spawn(async move {
        let mut id = 0;
        loop {
            id += 1;
            match listener.accept().await {
                Ok((tcp, _)) => drop(tokio::spawn(serve(tcp, id, relay.clone()))),
                Err(_) => tokio::time::sleep(Duration::from_millis(100)).await,
            }
        }
    });
    Ok(local)
}

async fn serve(tcp: TcpStream, id: u64, relay: Arc<Mutex<Relay>>) {
    let Ok(ws) = accept_async(tcp).await else { return };
    let (mut sink, mut stream) = ws.split();
    let (outbox, mut inbox) = channel::<String>(1024);
    lock(&relay).clients.insert(id, Client { outbox, subscriptions: HashMap::new() });
    let write = async {
        while let Some(text) = inbox.recv().await {
            if sink.send(Message::text(text)).await.is_err() {
                break;
            }
        }
    };
    let read = async {
        while let Some(Ok(message)) = stream.next().await {
            if let Message::Text(text) = message {
                lock(&relay).handle(id, &text);
            }
        }
    };
    tokio::select! {
        () = write => {}
        () = read => {}
    }
    lock(&relay).clients.remove(&id);
}

#[cfg(test)]
mod tests {
    use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async};

    use super::*;

    type Ws = WebSocketStream<MaybeTlsStream<TcpStream>>;

    async fn say(ws: &mut Ws, msg: Value) {
        ws.send(Message::text(msg.to_string())).await.unwrap();
    }

    async fn hear(ws: &mut Ws) -> Value {
        serde_json::from_str(ws.next().await.unwrap().unwrap().to_text().unwrap()).unwrap()
    }

    #[tokio::test]
    async fn delivers_events_to_matching_subscriptions_only() {
        let url = format!("ws://{}", start_relay("127.0.0.1:0").await.unwrap());
        let (mut a, _) = connect_async(&url).await.unwrap();
        let (mut b, _) = connect_async(&url).await.unwrap();
        say(&mut a, json!(["REQ", "s1", { "kinds": [20001], "#x": ["room"] }])).await;
        assert_eq!(hear(&mut a).await, json!(["EOSE", "s1"]));

        let event = |id: &str, kind: u32, room: &str| json!({ "id": id, "kind": kind, "tags": [["x", room]] });
        for (id, kind, room) in [("1", 20001, "other"), ("2", 1, "room"), ("3", 20001, "room")] {
            say(&mut b, json!(["EVENT", event(id, kind, room)])).await;
            assert_eq!(hear(&mut b).await, json!(["OK", id, true, ""]));
        }
        assert_eq!(hear(&mut a).await, json!(["EVENT", "s1", event("3", 20001, "room")]));

        say(&mut a, json!(["CLOSE", "s1"])).await;
        say(&mut a, json!("junk")).await;
        say(&mut a, json!(["REQ", "s2", {}])).await; // no filter fields: everything
        assert_eq!(hear(&mut a).await, json!(["EOSE", "s2"]));
        say(&mut b, json!(["EVENT", event("4", 7, "any")])).await;
        assert_eq!(hear(&mut a).await[1], "s2", "the closed subscription is silent");
    }
}
