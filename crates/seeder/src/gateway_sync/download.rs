//! Reading files from the gateway.

use std::{future::Future, time::Duration};

use anyhow::{Result, bail};
use swarmplay_core::{
    gateway::{GatewayError, GatewayObject, public_object_url},
    http::{HttpClient, HttpRequest},
    js::to_fixed,
};
use tokio::time::{sleep, timeout};

use super::GatewaySyncConfig;

/// The gateway ends a request after about 120 s, and a 55 MB file takes about that long. So files are read
/// in parts, and a part that fails is asked for again.
const PART: u64 = 8 * 1024 * 1024;
const PART_TRIES: u32 = 4;
const PART_TIME_LIMIT: Duration = Duration::from_secs(110);
const BUSY_TRIES: u32 = 8;

pub(super) async fn download(
    http: &dyn HttpClient,
    g: &GatewaySyncConfig,
    o: &GatewayObject,
) -> Result<Vec<u8>> {
    let mib = to_fixed(o.size as f64 / 1_048_576.0, 1);
    println!("… downloading {} ({mib} MiB)", o.key);
    let mut data = Vec::new();
    while (data.len() as u64) < o.size {
        let start = data.len() as u64;
        data.extend(read_part(http, g, o, start, PART.min(o.size - start)).await?);
    }
    Ok(data)
}

pub(super) async fn read_part(
    http: &dyn HttpClient,
    g: &GatewaySyncConfig,
    o: &GatewayObject,
    start: u64,
    len: u64,
) -> Result<Vec<u8>> {
    let url = public_object_url(&g.base_url, &g.bucket, &o.key);
    let mut problem = String::new();
    for _ in 0..PART_TRIES {
        let range = format!("bytes={start}-{}", start + len - 1);
        let answer = async {
            let req = HttpRequest::new("GET", &url).header("range", range);
            let res = http.send(req).await?;
            let whole = res.status == 200 && start == 0;
            if res.status != 206 && !whole {
                return Err(format!("HTTP {}", res.status));
            }
            let mut body = res.bytes().await?.to_vec();
            if whole {
                body.truncate(len as usize);
            }
            if body.len() as u64 == len {
                Ok(body)
            } else {
                Err(format!("only {} bytes", body.len()))
            }
        };
        match timeout(PART_TIME_LIMIT, answer).await {
            Ok(Ok(body)) => return Ok(body),
            Ok(Err(e)) => problem = e,
            Err(_) => problem = "timed out".into(),
        }
    }
    bail!("download of {} failed at byte {start}: {problem}", o.key)
}

/// Just after it starts, the gateway asks to wait while it connects to Telegram.
pub(super) async fn when_ready<T, F>(call: impl Fn() -> F) -> Result<T>
where
    F: Future<Output = Result<T, GatewayError>>,
{
    for _ in 1..BUSY_TRIES {
        match call().await {
            Err(GatewayError { retry_after: Some(wait), .. }) => {
                println!("… the gateway is not ready, trying again in {} s", wait.as_secs());
                sleep(wait).await;
            }
            other => return Ok(other?),
        }
    }
    Ok(call().await?)
}
