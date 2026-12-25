//! Markdown tables.

use swarmplay_core::js::to_fixed;

use crate::model::SimResult;

/// `12.3 ms`, or `n/a` when there is no value.
pub fn fmt(x: Option<f64>, digits: u8, unit: &str) -> String {
    x.map_or("n/a".into(), |x| to_fixed(x, digits) + unit)
}

/// One markdown table row.
pub fn row(cells: &[String]) -> String {
    format!("| {} |", cells.join(" | "))
}

pub fn table(rows: &[(&str, usize, SimResult)]) -> String {
    let mut out = "| Scenario | Nodes | Plays | Peer offload | Availability | \
                   Availability (target met) | TTFA p50 | TTFA p95 | Cache hit | Stalls | Failed | \
                   Web seed GB |\n\
                   |---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|"
        .to_owned();
    for (scenario, nodes, r) in rows {
        out.push('\n');
        out += &row(&[
            scenario.to_string(),
            nodes.to_string(),
            r.plays.to_string(),
            fmt(r.peer_offload_pct, 1, "%"),
            fmt(Some(r.availability_pct), 2, "%"),
            fmt(r.availability_target_met_pct, 2, "%"),
            fmt(r.ttfa_p50, 0, " ms"),
            fmt(r.ttfa_p95, 0, " ms"),
            fmt(r.cache_hit_rate.map(|h| h * 100.0), 1, "%"),
            r.stalls.to_string(),
            r.failed_plays.to_string(),
            to_fixed(r.webseed_bytes / 1024f64.powi(3), 1),
        ]);
    }
    out
}
