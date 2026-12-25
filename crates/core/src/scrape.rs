//! Availability from the swarm itself: ask a WebSocket tracker how many peers hold each song (BEP 48 over
//! the WebTorrent tracker protocol). A tracker only answers counts and cannot list what exists, which is why
//! the signed catalog is needed.

use std::{collections::HashMap, time::Duration};

use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::time::timeout;
use tokio_tungstenite::{connect_async, tungstenite::Message};

/// Trackers write an infohash as a JSON string with one character per byte.
pub fn hex_to_binary(hex: &str) -> Option<String> {
    let pairs = hex.as_bytes().chunks(2);
    pairs
        .map(|p| u8::from_str_radix(std::str::from_utf8(p).ok()?, 16).ok().map(char::from))
        .collect()
}

/// The reverse of [`hex_to_binary`]. `None` if a character is not a byte.
pub fn binary_to_hex(binary: &str) -> Option<String> {
    binary.chars().map(|c| u8::try_from(c).ok().map(|b| format!("{b:02x}"))).collect()
}

/// Seeders by infohash, for the songs the tracker knows. Best effort: a tracker that is down, slow or
/// confused gives an empty map.
pub async fn scrape_tracker(
    url: &str,
    infohashes: &[String],
    limit: Duration,
) -> HashMap<String, u64> {
    if infohashes.is_empty() {
        return HashMap::new();
    }
    timeout(limit, ask(url, infohashes)).await.ok().flatten().unwrap_or_default()
}

async fn ask(url: &str, infohashes: &[String]) -> Option<HashMap<String, u64>> {
    let (mut ws, _) = connect_async(url).await.ok()?;
    let hashes: Vec<String> = infohashes.iter().filter_map(|h| hex_to_binary(h)).collect();
    let request = json!({ "action": "scrape", "info_hash": hashes }).to_string();
    ws.send(Message::text(request)).await.ok()?;
    let reply = loop {
        let message = ws.next().await?.ok()?;
        // Skip pings; the answer is the first data message.
        if message.is_text() || message.is_binary() {
            break message;
        }
    };
    let _ = ws.close(None).await; // we have the answer, so a failed goodbye does not matter
    parse_reply(&serde_json::from_slice(&reply.into_data()).ok()?)
}

fn parse_reply(reply: &Value) -> Option<HashMap<String, u64>> {
    if reply["action"] != "scrape" {
        return None;
    }
    let files = reply["files"].as_object()?;
    let count = |v: &Value| v["complete"].as_f64().unwrap_or(0.0).max(0.0) as u64;
    Some(files.iter().filter_map(|(k, v)| Some((binary_to_hex(k)?, count(v)))).collect())
}

#[cfg(test)]
mod tests {
    use tokio::net::TcpListener;

    use super::*;

    /// A tracker that answers every scrape with this.
    async fn tracker(reply: impl Fn(Value) -> String + Send + 'static) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let (tcp, _) = listener.accept().await.unwrap();
            let mut ws = tokio_tungstenite::accept_async(tcp).await.unwrap();
            let request = ws.next().await.unwrap().unwrap();
            let request = serde_json::from_slice(&request.into_data()).unwrap();
            ws.send(Message::text(reply(request))).await.unwrap();
        });
        url
    }

    const SOON: Duration = Duration::from_secs(5);

    #[test]
    fn converts_infohashes_to_tracker_strings_and_back() {
        let hex = "00ff80a7";
        assert_eq!(hex_to_binary(hex).unwrap(), "\u{0}\u{ff}\u{80}\u{a7}");
        assert_eq!(binary_to_hex(&hex_to_binary(hex).unwrap()).unwrap(), hex);
        assert!(hex_to_binary("zz").is_none() && binary_to_hex("€").is_none());
    }

    #[tokio::test]
    async fn counts_seeders_per_song() {
        let url = tracker(|request| {
            assert_eq!(request["action"], "scrape");
            let first = request["info_hash"][0].as_str().unwrap();
            json!({ "action": "scrape", "files": { first: { "complete": 3 } } }).to_string()
        });
        let hash = "ab".repeat(20);
        let r = scrape_tracker(&url.await, std::slice::from_ref(&hash), SOON).await;
        assert_eq!(r, HashMap::from([(hash, 3)]));
    }

    #[tokio::test]
    async fn a_broken_or_missing_tracker_means_no_counts() {
        let hash = ["ab".repeat(20)];
        let url = tracker(|_| "not json".into()).await;
        assert!(scrape_tracker(&url, &hash, SOON).await.is_empty());
        assert!(scrape_tracker("ws://127.0.0.1:1", &hash, SOON).await.is_empty());
        assert!(scrape_tracker("ws://127.0.0.1:1", &[], SOON).await.is_empty());
    }
}
