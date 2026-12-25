//! ButterGateway: list a bucket and fix an object's content type in place. For the publisher only: the key
//! must never reach a browser or phone (`CLAUDE.md` rule 3). Listeners fetch public objects with plain GETs.

mod client;
mod sign;

pub use client::{GatewayClient, GatewayConfig, GatewayError, GatewayObject, public_object_url};
pub use sign::{ButterRequest, object_path, sign_butter_request};
