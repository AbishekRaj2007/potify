//! Reading a saved host-health record back. Stored data is untrusted input (an older version, a corrupted
//! store), so only valid rows are kept, and past `MAX_STATS_HOSTS` hosts the least-used are forgotten.

use serde_json::Value;

use super::source_score::{SourceStats, SourceStatsMap};
use crate::js;

pub const MAX_STATS_HOSTS: usize = 200;

pub fn clean_stats(raw: &Value) -> SourceStatsMap {
    let Some(rows) = raw.as_object() else { return SourceStatsMap::new() };
    let clean = rows.iter().filter(|(key, _)| is_origin(key)).filter_map(|(key, row)| {
        let num = |k: &str| row[k].as_f64().filter(|n| *n >= 0.0);
        let stats = SourceStats {
            successes: num("successes")? as u32,
            failures: num("failures")? as u32,
            consecutive_failures: num("consecutiveFailures")? as u32,
            ewma_ms: num("ewmaMs"),
            last_failure_at: num("lastFailureAt"),
        };
        Some((key.clone(), stats))
    });
    trim_stats(clean.collect())
}

fn is_origin(key: &str) -> bool {
    let host = key.strip_prefix("https://").or_else(|| key.strip_prefix("http://"));
    host.is_some_and(|h| !h.is_empty() && !h.contains(|c| c == '/' || js::is_space(c)))
}

pub fn trim_stats(map: SourceStatsMap) -> SourceStatsMap {
    if map.len() <= MAX_STATS_HOSTS {
        return map;
    }
    let mut rows: Vec<_> = map.into_iter().collect();
    rows.sort_by_key(|(_, s)| std::cmp::Reverse(u64::from(s.successes) + u64::from(s.failures)));
    rows.truncate(MAX_STATS_HOSTS);
    rows.into_iter().collect()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn keeps_valid_rows_and_drops_the_rest() {
        let ok = json!({"successes": 2, "failures": 1, "consecutiveFailures": 0, "ewmaMs": 12.5, "lastFailureAt": null});
        let raw = json!({
            "https://a.example": ok, "https://a.example/path": ok, "ftp://x": ok, "https://": ok,
            "https://b.example": {"successes": -1, "failures": 0, "consecutiveFailures": 0},
            "https://c.example": "junk",
        });
        let s = clean_stats(&raw);
        assert_eq!(s.keys().collect::<Vec<_>>(), ["https://a.example"]);
        assert_eq!(serde_json::to_value(s["https://a.example"]).unwrap(), ok);
        assert!(clean_stats(&json!([1])).is_empty() && clean_stats(&Value::Null).is_empty());
    }

    #[test]
    fn forgets_the_least_used_hosts_past_the_limit() {
        let row =
            |i: u32| (format!("https://h{i}"), SourceStats { successes: i, ..Default::default() });
        let s = trim_stats((0..MAX_STATS_HOSTS as u32 + 10).map(row).collect());
        assert_eq!(s.len(), MAX_STATS_HOSTS);
        assert!(!s.contains_key("https://h9") && s.contains_key("https://h10"));
    }
}
