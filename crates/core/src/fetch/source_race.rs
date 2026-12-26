use std::{future::Future, time::Duration};

use futures_util::{StreamExt, stream::FuturesUnordered};
use tokio::time::{Instant, sleep_until};
use tokio_util::sync::CancellationToken;

use super::types::Result;
use crate::error::SwarmplayError;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ProbeOutcome {
    pub ok: bool,
    /// Time until the source answered or gave up, in ms.
    pub ms: f64,
}

#[derive(Debug, Clone)]
pub struct RaceOptions {
    /// Start the next source if the current ones have not answered after this long.
    pub hedge: Duration,
    /// At most this many probes at once. 2 is the leader plus one backup.
    pub max_in_flight: usize,
    pub cancel: CancellationToken,
}

impl RaceOptions {
    pub fn new(hedge: Duration) -> Self {
        Self { hedge, max_in_flight: 2, cancel: CancellationToken::new() }
    }
}

/// A hedged race over sources ordered best first. Probe the leader; if it has not answered within `hedge`,
/// also probe the next one, and take whichever answers OK first. A failure starts the next one at once.
///
/// Asking every mirror on every play would waste their bandwidth, and asking strictly one at a time makes a
/// hung source cost a full timeout. Hedging costs one extra request, and only when the leader is slow.
///
/// Returns the winner, or `None` when every source failed. Probes still running at the end are dropped,
/// which cancels them. `on_outcome` sees every outcome that arrived before the race was decided.
pub async fn race_sources<P, F>(
    order: &[String],
    probe: P,
    opts: &RaceOptions,
    mut on_outcome: impl FnMut(&str, ProbeOutcome),
) -> Result<Option<String>>
where
    P: Fn(String) -> F,
    F: Future<Output = ProbeOutcome>,
{
    let mut waiting = order.iter();
    let mut running = FuturesUnordered::new();
    let mut hedges: Vec<Instant> = Vec::new();
    loop {
        // Every pass follows a start, a failure or a hedge: each of them may start one more source.
        if running.len() < opts.max_in_flight.max(1)
            && let Some(url) = waiting.next()
        {
            let outcome = probe(url.clone());
            running.push(async move { (url, outcome.await) });
            hedges.push(Instant::now() + opts.hedge);
        }
        if running.is_empty() {
            return Ok(None);
        }
        let hedge = hedges.iter().min().copied();
        tokio::select! {
            biased;
            () = opts.cancel.cancelled() => return Err(SwarmplayError::Aborted),
            Some((url, outcome)) = running.next() => {
                on_outcome(url, outcome);
                if outcome.ok {
                    return Ok(Some(url.clone()));
                }
            }
            () = sleep_until(hedge.unwrap_or_else(Instant::now)), if hedge.is_some() => {
                hedges.retain(|h| Some(*h) != hedge);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::cell::{Cell, RefCell};

    use tokio::time::sleep;

    use super::*;

    fn urls(names: &[&str]) -> Vec<String> {
        names.iter().map(|s| s.to_string()).collect()
    }

    /// Each source answers after `delay` ms with ok or not. The clock is paused, so this takes no real time.
    async fn race(
        plan: &[(&str, u64, bool)],
        hedge: u64,
    ) -> (Option<String>, Vec<String>, Vec<String>, u128) {
        let (started, seen) = (RefCell::new(vec![]), RefCell::new(vec![]));
        let order = urls(&plan.iter().map(|p| p.0).collect::<Vec<_>>());
        let t0 = Instant::now();
        let probe = |url: String| {
            started.borrow_mut().push(url.clone());
            let (_, delay, ok) = *plan.iter().find(|p| p.0 == url).unwrap();
            async move {
                sleep(Duration::from_millis(delay)).await;
                ProbeOutcome { ok, ms: delay as f64 }
            }
        };
        let opts = RaceOptions::new(Duration::from_millis(hedge));
        let winner = race_sources(&order, probe, &opts, |u, o| {
            seen.borrow_mut().push(format!("{u}:{}", o.ok))
        })
        .await
        .unwrap();
        (winner, started.into_inner(), seen.into_inner(), t0.elapsed().as_millis())
    }

    #[tokio::test(start_paused = true)]
    async fn asks_only_the_leader_when_it_answers_quickly() {
        let (winner, started, ..) = race(&[("a", 5, true), ("b", 5, true)], 100).await;
        assert_eq!((winner.as_deref(), started.len()), (Some("a"), 1));
    }

    #[tokio::test(start_paused = true)]
    async fn starts_a_backup_when_the_leader_is_slow() {
        let (winner, started, seen, ms) =
            race(&[("a", 300, true), ("b", 10, true), ("c", 1, true)], 20).await;
        assert_eq!(winner.as_deref(), Some("b"));
        assert_eq!(started, ["a", "b"]);
        assert_eq!(seen, ["b:true"], "the loser is not reported");
        assert_eq!(ms, 30);
    }

    #[tokio::test(start_paused = true)]
    async fn moves_on_at_once_when_a_source_fails() {
        let (winner, _, _, ms) = race(&[("a", 1, false), ("b", 1, true)], 5000).await;
        assert_eq!((winner.as_deref(), ms), (Some("b"), 2));
    }

    #[tokio::test(start_paused = true)]
    async fn never_has_more_than_two_probes_in_flight() {
        let (now, peak) = (Cell::new(0), Cell::new(0));
        let probe = |_| {
            now.set(now.get() + 1);
            peak.set(peak.get().max(now.get()));
            let now = &now;
            async move {
                sleep(Duration::from_millis(30)).await;
                now.set(now.get() - 1);
                ProbeOutcome { ok: false, ms: 30.0 }
            }
        };
        let opts = RaceOptions::new(Duration::from_millis(1));
        let r = race_sources(&urls(&["a", "b", "c", "d", "e"]), probe, &opts, |_, _| {}).await;
        assert_eq!(r, Ok(None));
        assert_eq!(peak.get(), 2);
    }

    #[tokio::test(start_paused = true)]
    async fn returns_none_when_every_source_fails_or_there_are_none() {
        let (winner, _, seen, _) = race(&[("a", 1, false), ("b", 2, false)], 100).await;
        assert_eq!(winner, None);
        assert_eq!(seen, ["a:false", "b:false"]);
        assert_eq!(race(&[], 1).await.0, None);
    }

    #[tokio::test(start_paused = true)]
    async fn stops_with_an_error_when_cancelled() {
        let opts = RaceOptions::new(Duration::from_millis(100));
        let cancel = opts.cancel.clone();
        tokio::spawn(async move {
            sleep(Duration::from_millis(10)).await;
            cancel.cancel();
        });
        let r = race_sources(&urls(&["a"]), |_| std::future::pending(), &opts, |_, _| {}).await;
        assert_eq!(r, Err(SwarmplayError::Aborted));
    }
}
