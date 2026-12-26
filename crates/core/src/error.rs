//! Typed errors for expected failures (`CLAUDE.md`: never swallow errors silently).
//! The messages are user-facing, so they are short and say what happened.

use thiserror::Error;

#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum SwarmplayError {
    #[error("This track has been removed ({}).", short(.sha256))]
    Blocked { sha256: String },
    #[error(
        "Downloaded file failed verification (expected {}, got {}).",
        short(.expected),
        short(.actual)
    )]
    Integrity { expected: String, actual: String },
    #[error("The request was cancelled.")]
    Aborted,
    #[error("{what} timed out after {ms} ms.")]
    Timeout { what: &'static str, ms: u64 },
    #[error("This track is not available right now. You can request it.")]
    Unavailable,
    #[error("This track has no HTTP source yet.")]
    NoWebSeed,
    #[error("{0}")]
    Http(String),
    /// A transport or storage failure with its own message.
    #[error("{0}")]
    Other(String),
}

impl SwarmplayError {
    /// Stable code, the same strings the TypeScript errors use.
    pub fn code(&self) -> &'static str {
        match self {
            Self::Blocked { .. } => "blocked",
            Self::Integrity { .. } => "integrity",
            Self::Aborted => "aborted",
            Self::Timeout { .. } => "timeout",
            Self::Unavailable => "unavailable",
            Self::NoWebSeed => "no-web-seed",
            Self::Http(_) => "http",
            Self::Other(_) => "other",
        }
    }
}

/// The first 8 characters of a hash: enough to recognise it, short enough to read.
fn short(hash: &str) -> &str {
    hash.get(..8).unwrap_or(hash)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn messages_and_codes_match_the_typescript_errors() {
        let e = SwarmplayError::Integrity { expected: "a".repeat(64), actual: "b".repeat(64) };
        assert_eq!(
            e.to_string(),
            "Downloaded file failed verification (expected aaaaaaaa, got bbbbbbbb)."
        );
        assert_eq!(e.code(), "integrity");
        let e = SwarmplayError::Blocked { sha256: "abc".into() }; // shorter than 8: shown whole
        assert_eq!(e.to_string(), "This track has been removed (abc).");
        let e = SwarmplayError::Timeout { what: "Download", ms: 50 };
        assert_eq!(e.to_string(), "Download timed out after 50 ms.");
    }
}
