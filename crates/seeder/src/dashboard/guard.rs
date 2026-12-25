//! Who may talk to the dashboard. It holds the publisher's keys, so it answers only the person at this
//! machine. It listens on the loopback address, checks the `Host` header (against DNS rebinding), and wants
//! a secret token that is new in every run.

use swarmplay_core::hash::sha256_hex;

/// Only this machine's names with our own port. A page that rebinds another name to 127.0.0.1 is refused.
pub fn host_allowed(host: Option<&str>, port: u16) -> bool {
    host.is_some_and(|h| h == format!("127.0.0.1:{port}") || h == format!("localhost:{port}"))
}

/// Browsers send `Origin` with cross-site and with POST requests: only our own page is accepted. Without
/// one it is a plain GET from the same site.
pub fn origin_allowed(origin: Option<&str>, port: u16) -> bool {
    origin.is_none_or(|o| host_allowed(o.strip_prefix("http://"), port))
}

pub fn cookie_value<'a>(header: &'a str, name: &str) -> Option<&'a str> {
    header.split(';').find_map(|part| part.trim().strip_prefix(name)?.strip_prefix('='))
}

/// Compares hashes, so the time it takes says nothing about how much of a guess was right.
pub fn token_ok(given: Option<&str>, expected: &str) -> bool {
    given.is_some_and(|g| sha256_hex(g) == sha256_hex(expected))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_loopback_names_on_our_port() {
        assert!(
            host_allowed(Some("127.0.0.1:3200"), 3200)
                && host_allowed(Some("localhost:3200"), 3200)
        );
        for bad in [None, Some("evil.example:3200"), Some("127.0.0.1:9999"), Some("127.0.0.1")] {
            assert!(!host_allowed(bad, 3200), "{bad:?}");
        }
    }

    #[test]
    fn rejects_a_foreign_origin() {
        assert!(origin_allowed(None, 3200) && origin_allowed(Some("http://127.0.0.1:3200"), 3200));
        assert!(!origin_allowed(Some("https://evil.example"), 3200));
        assert!(!origin_allowed(Some("null"), 3200));
    }

    #[test]
    fn checks_the_token_and_reads_cookies() {
        assert!(token_ok(Some("abc"), "abc"));
        assert!(
            !token_ok(Some("abd"), "abc") && !token_ok(Some(""), "abc") && !token_ok(None, "abc")
        );
        assert_eq!(cookie_value("a=1; swarmplay_dash=t=k", "swarmplay_dash"), Some("t=k"));
        assert_eq!(
            cookie_value("xswarmplay_dash=1; swarmplay_dashboard=2", "swarmplay_dash"),
            None
        );
    }
}
