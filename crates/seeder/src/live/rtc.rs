//! WebRTC data channels to browsers, with the pure Rust `webrtc` crate.

use std::{sync::Arc, time::Duration};

use anyhow::{Context, Result, ensure};
use bytes::Bytes;
use tokio::{
    sync::{Mutex, Notify, mpsc, oneshot},
    time::timeout,
};
use webrtc::{
    api::{API, APIBuilder},
    data_channel::RTCDataChannel,
    ice_transport::ice_server::RTCIceServer,
    peer_connection::{
        RTCPeerConnection, configuration::RTCConfiguration,
        peer_connection_state::RTCPeerConnectionState,
        sdp::session_description::RTCSessionDescription,
    },
};

/// The servers that tell us our public address. The web app uses the same two.
pub const STUN: [&str; 2] = ["stun:stun.l.google.com:19302", "stun:global.stun.twilio.com:3478"];

/// The answer goes through a tracker in one message, so it waits for our addresses, but not for long.
const GATHER: Duration = Duration::from_secs(5);
const CONNECT: Duration = Duration::from_secs(30);
/// Data waiting inside a connection. More would only sit in memory.
const HIGH_WATER: usize = 1024 * 1024;
const LOW_WATER: usize = 256 * 1024;
/// A connection that takes nothing for this long is dead.
const STALLED: Duration = Duration::from_secs(60);

pub struct Rtc {
    api: API,
    stun: Vec<String>,
}

/// An answered offer. [`Link::close`] must be called in the end.
pub struct Link {
    connection: Arc<RTCPeerConnection>,
    channel: oneshot::Receiver<Arc<RTCDataChannel>>,
    incoming: mpsc::Receiver<Bytes>,
    gone: Arc<Notify>,
}

impl Rtc {
    pub fn new(stun: &[&str]) -> Self {
        Self { api: APIBuilder::new().build(), stun: stun.iter().map(|s| s.to_string()).collect() }
    }

    /// Answer an offer. Returns the answer's SDP, which the caller sends back through the tracker.
    pub async fn answer(&self, offer: String) -> Result<(String, Link)> {
        let ice_servers = vec![RTCIceServer { urls: self.stun.clone(), ..Default::default() }];
        let config = RTCConfiguration { ice_servers, ..Default::default() };
        let connection = Arc::new(self.api.new_peer_connection(config).await?);
        let link = Link::new(connection);
        match timeout(CONNECT, link.negotiate(offer)).await.context("it took too long") {
            Ok(Ok(sdp)) => Ok((sdp, link)),
            Ok(Err(e)) | Err(e) => {
                link.close().await;
                Err(e)
            }
        }
    }
}

impl Link {
    fn new(connection: Arc<RTCPeerConnection>) -> Self {
        let gone = Arc::new(Notify::new());
        let signal = gone.clone();
        connection.on_peer_connection_state_change(Box::new(move |state| {
            if matches!(state, RTCPeerConnectionState::Failed | RTCPeerConnectionState::Closed) {
                signal.notify_one();
            }
            Box::pin(async {})
        }));

        let (opened, channel) = oneshot::channel();
        let (received, incoming) = mpsc::channel(16);
        // A peer needs one channel. Any other it opens is ignored.
        let first = Arc::new(Mutex::new(Some((opened, received))));
        let closed = gone.clone();
        connection.on_data_channel(Box::new(move |channel| {
            let (first, closed) = (first.clone(), closed.clone());
            Box::pin(async move {
                let Some((opened, received)) = first.lock().await.take() else { return };
                channel.on_message(Box::new(move |message| {
                    let received = received.clone();
                    // Waiting here makes the peer wait too, when it sends faster than we read.
                    Box::pin(async move { drop(received.send(message.data).await) })
                }));
                channel.on_close(Box::new(move || {
                    closed.notify_one();
                    Box::pin(async {})
                }));
                let ready = channel.clone();
                channel.on_open(Box::new(move || {
                    let _ = opened.send(ready);
                    Box::pin(async {})
                }));
            })
        }));
        Self { connection, channel, incoming, gone }
    }

    async fn negotiate(&self, offer: String) -> Result<String> {
        let c = &self.connection;
        c.set_remote_description(RTCSessionDescription::offer(offer)?).await?;
        let answer = c.create_answer(None).await?;
        let mut gathered = c.gathering_complete_promise().await;
        c.set_local_description(answer).await?;
        // Without every address the answer may still work.
        let _ = timeout(GATHER, gathered.recv()).await;
        Ok(c.local_description().await.context("no answer")?.sdp)
    }

    /// Wait for the listener, then give its stream to `serve` until that is done or the listener is gone.
    pub async fn run<F>(
        &mut self,
        serve: impl FnOnce(mpsc::Receiver<Bytes>, mpsc::Sender<Bytes>) -> F,
    ) -> Result<()>
    where
        F: Future<Output = Result<()>>,
    {
        let channel = tokio::select! {
            opened = timeout(CONNECT, &mut self.channel) => opened.context("it did not connect")??,
            () = self.gone.notified() => return Ok(()),
        };
        let (outgoing, to_send) = mpsc::channel(4);
        let incoming = std::mem::replace(&mut self.incoming, mpsc::channel(1).1);
        tokio::select! {
            served = async { tokio::join!(serve(incoming, outgoing), send_all(&channel, to_send)) } => {
                served.0.and(served.1)
            }
            () = self.gone.notified() => Ok(()),
        }
    }

    pub async fn close(&self) {
        let _ = self.connection.close().await;
    }
}

/// Send everything, keeping only a little inside the connection.
async fn send_all(channel: &RTCDataChannel, mut data: mpsc::Receiver<Bytes>) -> Result<()> {
    let room = Arc::new(Notify::new());
    let signal = room.clone();
    channel.set_buffered_amount_low_threshold(LOW_WATER).await;
    channel
        .on_buffered_amount_low(Box::new(move || {
            signal.notify_one();
            Box::pin(async {})
        }))
        .await;
    while let Some(message) = data.recv().await {
        channel.send(&message).await?;
        if channel.buffered_amount().await > HIGH_WATER {
            timeout(STALLED, room.notified()).await.context("the connection stalled")?;
        }
    }
    // Let the last bytes leave before the connection is closed.
    for _ in 0..50 {
        if channel.buffered_amount().await == 0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    Ok(())
}

/// Two TLS libraries are in this program: `reqwest` brings aws-lc and `webrtc` brings ring. rustls then does
/// not choose by itself and stops the program at the first `wss://` connection, so we choose.
pub fn choose_tls_library() {
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
}

/// An offer is a few KB. A tracker could send anything.
pub fn check_offer(sdp: &str) -> Result<()> {
    ensure!(sdp.len() <= 64 * 1024, "the offer is too long");
    Ok(())
}
