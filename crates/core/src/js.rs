//! Small helpers that behave like JavaScript where Rust's defaults differ.
//! Used where the difference would show: signed bytes, stored text and generated tables.

use std::cmp::Ordering;

use serde::Serializer;
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

/// `\s` in a JavaScript regex, which is also what `String.trim` removes. Unlike `char::is_whitespace`
/// it includes the byte order mark and leaves out U+0085.
pub fn is_space(c: char) -> bool {
    c == '\u{feff}' || (c != '\u{85}' && c.is_whitespace())
}

pub fn trim(s: &str) -> &str {
    s.trim_matches(is_space)
}

/// `s.replace(/\s+/g, ' ').trim()`
pub fn collapse_spaces(s: &str) -> String {
    s.split(is_space).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ")
}

/// `s.length`: JavaScript counts UTF-16 code units.
pub fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// `s.slice(0, max)`, except that a character is never cut in half.
pub fn utf16_prefix(s: &str, max: usize) -> &str {
    let mut units = 0;
    for (at, c) in s.char_indices() {
        units += c.len_utf16();
        if units > max {
            return &s[..at];
        }
    }
    s
}

/// `Math.round`: halves go up, also below zero (`f64::round` moves them away from zero).
pub fn round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// `String(x)` for a finite number: `1e21` and `0.1` print as in JavaScript, and `-0` prints as `0`.
pub fn number_to_string(x: f64) -> String {
    ryu_js::Buffer::new().format(x).to_owned()
}

/// `x.toFixed(digits)`: exact ties round up, where Rust's `{:.1}` rounds them to even.
pub fn to_fixed(x: f64, digits: u8) -> String {
    ryu_js::Buffer::new().format_to_fixed(x, digits).to_owned()
}

/// Serde helper: write `120` and not `120.0`, as `JSON.stringify` does. Use with `serialize_with`.
pub fn ser_number<S: Serializer>(x: &f64, s: S) -> Result<S::Ok, S::Error> {
    if x.fract() == 0.0 && x.abs() < 9e15 {
        s.serialize_i64(*x as i64)
    } else {
        s.serialize_f64(*x)
    }
}

/// [`ser_number`] for an optional number.
pub fn ser_opt_number<S: Serializer>(x: &Option<f64>, s: S) -> Result<S::Ok, S::Error> {
    match x {
        Some(x) => ser_number(x, s),
        None => s.serialize_none(),
    }
}

/// `encodeURIComponent`
pub fn encode_uri_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// `new Date(ms).toISOString()`
pub fn iso_string(ms: i64) -> String {
    // Days to a calendar date, counting from 1 March so the leap day comes last (Howard Hinnant's method).
    let days = ms.div_euclid(86_400_000) + 719_468;
    let era = days.div_euclid(146_097);
    let doe = days.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let (day, month) = (doy - (153 * mp + 2) / 5 + 1, if mp < 10 { mp + 3 } else { mp - 9 });
    let year = yoe + era * 400 + i64::from(month <= 2);
    let t = ms.rem_euclid(86_400_000);
    let (h, m, s) = (t / 3_600_000, t / 60_000 % 60, t / 1000 % 60);
    format!("{year:04}-{month:02}-{day:02}T{h:02}:{m:02}:{s:02}.{:03}Z", t % 1000)
}

/// Close to `a.localeCompare(b)`: letters compare without case or accents first, and digits come before
/// letters. The full rules need the ICU tables, which is too much for ordering a list of titles.
pub fn locale_cmp(a: &str, b: &str) -> Ordering {
    let base = |s: &str| -> Vec<(u8, char)> {
        s.nfkd()
            .filter(|c| !is_combining_mark(*c))
            .flat_map(char::to_lowercase)
            .map(|c| {
                (
                    if is_space(c) {
                        0
                    } else if c.is_alphabetic() {
                        3
                    } else if c.is_numeric() {
                        2
                    } else {
                        1
                    },
                    c,
                )
            })
            .collect()
    };
    let accents = |s: &str| s.nfkd().filter(|c| is_combining_mark(*c)).collect::<String>();
    // On a tie: no accents first, then lower case first (as ICU does), so the order is total.
    base(a).cmp(&base(b)).then_with(|| accents(a).cmp(&accents(b))).then_with(|| b.cmp(a))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rounds_halves_up_like_math_round() {
        assert_eq!([round(2.5), round(-2.5), round(-0.4), round(1.2)], [3.0, -2.0, 0.0, 1.0]);
    }

    #[test]
    fn prints_numbers_like_javascript() {
        let cases = [
            (1.0, "1"),
            (-0.0, "0"),
            (0.1, "0.1"),
            (-9.5, "-9.5"),
            (1e21, "1e+21"),
            (1e-7, "1e-7"),
        ];
        for (x, want) in cases {
            assert_eq!(number_to_string(x), want);
        }
        assert_eq!(
            [to_fixed(2.5, 0), to_fixed(1.25, 1), to_fixed(100.0, 2)],
            ["3", "1.3", "100.00"]
        );
    }

    #[test]
    fn measures_and_cuts_text_in_utf16_units() {
        assert_eq!(utf16_len("a😀"), 3);
        assert_eq!(utf16_prefix("a😀b", 2), "a"); // the emoji needs two units and only one is left
        assert_eq!(utf16_prefix("a😀b", 3), "a😀");
        assert_eq!(utf16_prefix("abc", 9), "abc");
    }

    #[test]
    fn collapses_the_whitespace_javascript_knows() {
        assert_eq!(collapse_spaces("  a\u{a0}\u{feff} b\n"), "a b");
    }

    #[test]
    fn sorts_titles_the_way_a_person_expects() {
        let mut v = ["b", "É", "a", "10", "Z", "e", "A"];
        v.sort_by(|a, b| locale_cmp(a, b));
        assert_eq!(v, ["10", "a", "A", "b", "e", "É", "Z"]);
    }

    #[test]
    fn writes_dates_like_to_iso_string() {
        for (ms, want) in [
            (0, "1970-01-01T00:00:00.000Z"),
            (951_782_400_123, "2000-02-29T00:00:00.123Z"),
            (1_766_707_199_000, "2025-12-25T23:59:59.000Z"),
            (-1, "1969-12-31T23:59:59.999Z"),
        ] {
            assert_eq!(iso_string(ms), want);
        }
    }

    #[test]
    fn encodes_uri_components() {
        assert_eq!(encode_uri_component("a b/é(1)"), "a%20b%2F%C3%A9(1)");
    }
}
