//! The licenses a catalog entry may declare, and the checks for links and text that come with it.

use url::Url;

use crate::js;

/// `artist-granted` needs a source link that proves the grant.
pub const ALLOWED_LICENSES: [&str; 7] = [
    "CC0",
    "CC-BY-4.0",
    "CC-BY-SA-4.0",
    "CC-BY-NC-4.0",
    "CC-BY-NC-SA-4.0",
    "public-domain",
    "artist-granted",
];

pub fn is_allowed_license(license: &str) -> bool {
    ALLOWED_LICENSES.contains(&license)
}

/// The canonical text of a license, so sharing a song does not need a link typed in. `artist-granted` has
/// none: the grant is whatever the artist wrote, so it always needs a link.
pub fn license_url(license: &str) -> Option<&'static str> {
    Some(match license {
        "CC0" => "https://creativecommons.org/publicdomain/zero/1.0/",
        "CC-BY-4.0" => "https://creativecommons.org/licenses/by/4.0/",
        "CC-BY-SA-4.0" => "https://creativecommons.org/licenses/by-sa/4.0/",
        "CC-BY-NC-4.0" => "https://creativecommons.org/licenses/by-nc/4.0/",
        "CC-BY-NC-SA-4.0" => "https://creativecommons.org/licenses/by-nc-sa/4.0/",
        "public-domain" => "https://creativecommons.org/publicdomain/mark/1.0/",
        _ => return None,
    })
}

/// Source value for songs the sharer says are their own work. It is a fixed marker and not a URL, so it
/// cannot point anywhere; it records that the claim was made.
pub const SELF_SOURCE: &str = "self:own-work";

pub fn is_valid_source(s: &str) -> bool {
    s == SELF_SOURCE || is_http_url(s)
}

pub fn is_http_url(s: &str) -> bool {
    js::utf16_len(s) <= 2048 && Url::parse(s).is_ok_and(|u| matches!(u.scheme(), "http" | "https"))
}

/// Strip control characters and collapse whitespace. Metadata is only ever shown as text, but keep it tidy.
pub fn clean_text(s: &str) -> String {
    let no_controls: String =
        s.chars().map(|c| if c <= '\u{1f}' || c == '\u{7f}' { ' ' } else { c }).collect();
    js::collapse_spaces(&no_controls)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_license_but_artist_granted_has_a_canonical_link() {
        for l in ALLOWED_LICENSES {
            assert_eq!(license_url(l).is_some(), l != "artist-granted", "{l}");
            assert!(license_url(l).is_none_or(is_http_url));
        }
        assert!(!is_allowed_license("All-Rights-Reserved"));
    }

    #[test]
    fn a_source_is_a_web_link_or_the_own_work_marker() {
        assert!(is_valid_source("https://example.org/song") && is_valid_source(SELF_SOURCE));
        for bad in [
            "javascript:alert(1)",
            "self:other",
            "self:own-work ",
            "data:text/html,x",
            "",
            "file:///x",
        ] {
            assert!(!is_valid_source(bad), "{bad}");
        }
        assert!(!is_http_url(&format!("https://x.example/{}", "a".repeat(2100))));
    }

    #[test]
    fn text_loses_control_characters_and_extra_spaces() {
        assert_eq!(clean_text(" a\u{0}b\t\n c\u{7f} "), "a b c");
    }
}
