use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

use crate::js;

/// Names are typed by people and tags are inconsistent ("Daft Punk", "daft punk "), so they are compared
/// through one normal form. An empty result means "unknown", which never matches anything.
pub fn norm_key(name: &str) -> String {
    let plain: String =
        name.nfkd().filter(|c| !is_combining_mark(*c)).flat_map(char::to_lowercase).collect();
    js::collapse_spaces(&plain)
}

/// Album names repeat across artists ("Greatest Hits"), so an album is identified with its artist. Empty
/// unless both are known.
pub fn album_key(artist: &str, album: Option<&str>) -> String {
    let (a, b) = (norm_key(artist), norm_key(album.unwrap_or_default()));
    if a.is_empty() || b.is_empty() { String::new() } else { format!("{a}|{b}") }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ignores_case_spacing_and_accents() {
        assert_eq!(norm_key("  Dáft   PUNK "), "daft punk");
        assert_eq!(norm_key("Beyoncé"), norm_key("beyonce"));
        assert_eq!(norm_key("   "), "");
    }

    #[test]
    fn an_album_is_tied_to_its_artist() {
        assert_ne!(album_key("A", Some("Greatest Hits")), album_key("B", Some("Greatest Hits")));
        assert_eq!(album_key(" a ", Some("GREATEST hits")), album_key("A", Some("Greatest Hits")));
        assert_eq!(
            [album_key("A", Some("")), album_key("", Some("X")), album_key("A", None)],
            [""; 3]
        );
    }
}
