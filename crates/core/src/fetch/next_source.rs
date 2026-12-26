use std::collections::HashSet;

/// Which web source the player should switch to when playback of `current` fails. `urls` is the song's full
/// source list. It returns the next source after the current one, wrapping to earlier ones that were not
/// tried yet. `None` means the player was not on a web source, or every source was tried. The caller keeps
/// `tried` per song, so two flapping mirrors cannot loop forever.
pub fn next_web_source<'a>(
    urls: &'a [String],
    current: &str,
    tried: &HashSet<String>,
) -> Option<&'a str> {
    let at = urls.iter().position(|u| u == current)?;
    urls[at + 1..].iter().chain(&urls[..at]).map(String::as_str).find(|u| !tried.contains(*u))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn next(current: &str, tried: &[&str]) -> Option<String> {
        let urls = ["a", "b", "c"].map(String::from);
        let tried = tried.iter().map(|s| s.to_string()).collect();
        next_web_source(&urls, current, &tried).map(Into::into)
    }

    #[test]
    fn moves_on_in_order_and_wraps_to_an_untried_source() {
        assert_eq!(next("a", &["a"]).as_deref(), Some("b"));
        assert_eq!(next("b", &["a", "b"]).as_deref(), Some("c"));
        assert_eq!(next("c", &["b", "c"]).as_deref(), Some("a"));
    }

    #[test]
    fn stops_when_everything_was_tried_or_the_source_is_not_a_web_one() {
        assert_eq!(next("c", &["a", "b", "c"]), None);
        assert_eq!(next("blob:http://app/123", &[]), None);
    }
}
