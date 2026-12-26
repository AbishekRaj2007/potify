//! Random values from the system: tokens that must not be guessed, and ids.

use swarmplay_core::hash::to_hex;

fn bytes<const N: usize>() -> [u8; N] {
    let mut b = [0; N];
    getrandom::fill(&mut b).expect("the system has a random source");
    b
}

/// A secret for one run of the dashboard.
pub fn token() -> String {
    to_hex(&bytes::<24>())
}

/// A version 4 UUID.
pub fn uuid() -> String {
    let mut b = bytes::<16>();
    b[6] = b[6] & 0x0f | 0x40;
    b[8] = b[8] & 0x3f | 0x80;
    let h = to_hex(&b);
    [&h[..8], &h[8..12], &h[12..16], &h[16..20], &h[20..]].join("-")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uuids_have_the_version_4_shape_and_differ() {
        let id = uuid();
        assert_eq!((id.len(), &id[14..15]), (36, "4"));
        assert!("89ab".contains(&id[19..20]));
        assert_ne!(id, uuid());
        assert_ne!(token(), token());
    }
}
