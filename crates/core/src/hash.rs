//! SHA-256 and hex helpers.

use sha2::{Digest, Sha256};

pub fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn sha256_hex(data: impl AsRef<[u8]>) -> String {
    to_hex(&Sha256::digest(data.as_ref()))
}

fn is_lower_hex(s: &str, len: usize) -> bool {
    s.len() == len && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub fn is_sha256_hex(s: &str) -> bool {
    is_lower_hex(s, 64)
}

pub fn is_infohash_hex(s: &str) -> bool {
    is_lower_hex(s, 40)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hashes_to_lower_case_hex() {
        assert_eq!(
            sha256_hex(""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert!(is_sha256_hex(&sha256_hex("abc")));
    }

    #[test]
    fn checks_length_and_alphabet() {
        assert!(is_infohash_hex(&"a".repeat(40)));
        for bad in ["A".repeat(40), "a".repeat(39), "g".repeat(40), String::new()] {
            assert!(!is_infohash_hex(&bad));
        }
    }
}
