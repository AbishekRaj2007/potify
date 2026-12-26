//! A small S3 client: what the publisher needs to store songs. ButterDB, R2, MinIO and S3 all accept it.

mod client;
pub(crate) mod sigv4;

pub use client::{S3Client, S3Config, S3Error, S3Object};
pub use sigv4::{Credentials, sign_request};
