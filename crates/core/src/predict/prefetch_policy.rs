use super::next_song::{Confidence, NextSongModel, confident_prediction, predict_next};
use crate::gapless::NetworkInfo;

/// Why a guess may not be downloaded on this connection.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PrefetchRefusal {
    SaveData,
    Metered,
    Slow,
    Offline,
}

/// May a guessed song be downloaded now? A guess can be wrong and then wastes the listener's data, so the
/// rules are conservative. No information means yes: most platforms without it are on fixed lines.
pub fn predictive_prefetch_allowed(net: &NetworkInfo) -> Result<(), PrefetchRefusal> {
    if net.save_data {
        Err(PrefetchRefusal::SaveData)
    } else if net.kind == Some("none") {
        Err(PrefetchRefusal::Offline)
    } else if net.metered || net.kind == Some("cellular") {
        Err(PrefetchRefusal::Metered)
    } else if matches!(net.effective_type, Some("3g" | "2g" | "slow-2g")) {
        Err(PrefetchRefusal::Slow)
    } else {
        Ok(())
    }
}

pub struct PrefetchChoice<'a> {
    pub model: &'a NextSongModel,
    /// The song playing now.
    pub current: &'a str,
    /// The queue's next song, which the queue rule already downloads.
    pub queue_next: Option<&'a str>,
    /// Songs already on the device: nothing to gain.
    pub is_cached: &'a dyn Fn(&str) -> bool,
    /// False for blocked songs and songs the catalog no longer lists.
    pub is_allowed: &'a dyn Fn(&str) -> bool,
    pub confidence: Confidence,
}

/// The one guessed song worth downloading early. When the queue already names a next song, the guess must be
/// what this person more often plays here; otherwise the queue is trusted and nothing extra is spent.
pub fn choose_predicted_prefetch(c: &PrefetchChoice) -> Option<String> {
    let mut all = predict_next(c.model, c.current, &[c.current]);
    let is_queued = |infohash: &str| Some(infohash) == c.queue_next;
    let queued = all.iter().find(|p| is_queued(&p.infohash)).map_or(0.0, |p| p.probability);
    all.retain(|p| !is_queued(&p.infohash) && (c.is_allowed)(&p.infohash));
    // Confidence is judged on the best usable guess. If that one is cached, there is nothing to do.
    let top = confident_prediction(&all, c.confidence)?;
    (top.probability > queued && !(c.is_cached)(&top.infohash)).then(|| top.infohash.clone())
}

#[cfg(test)]
mod tests {
    use super::{super::PlayEvent, *};

    fn allowed(net: NetworkInfo) -> Result<(), PrefetchRefusal> {
        predictive_prefetch_allowed(&net)
    }

    #[test]
    fn allows_fast_unmetered_connections_and_missing_information() {
        let wifi = NetworkInfo { kind: Some("wifi"), ..Default::default() };
        assert_eq!(allowed(NetworkInfo::default()), Ok(()));
        assert_eq!(allowed(NetworkInfo { effective_type: Some("4g"), ..wifi }), Ok(()));
    }

    #[test]
    fn refuses_data_saver_metered_slow_and_offline_connections() {
        use PrefetchRefusal::*;
        let net = NetworkInfo { kind: Some("wifi"), ..Default::default() };
        assert_eq!(allowed(NetworkInfo { save_data: true, ..net }), Err(SaveData));
        assert_eq!(allowed(NetworkInfo { metered: true, ..net }), Err(Metered));
        assert_eq!(allowed(NetworkInfo { kind: Some("cellular"), ..net }), Err(Metered));
        assert_eq!(allowed(NetworkInfo { effective_type: Some("3g"), ..net }), Err(Slow));
        assert_eq!(allowed(NetworkInfo { kind: Some("none"), ..net }), Err(Offline));
    }

    /// The listener played `next` right after "a" this many times.
    fn habit(rows: &[(&str, u32)]) -> NextSongModel {
        let mut plays = Vec::new();
        let mut at = 0.0;
        for (next, times) in rows {
            for _ in 0..*times {
                at += 3_600_000.0; // a new session
                plays.push(PlayEvent { at, infohash: "a".into() });
                plays.push(PlayEvent { at: at + 240_000.0, infohash: next.to_string() });
            }
        }
        NextSongModel::build(&plays, at)
    }

    fn choose(
        m: &NextSongModel,
        queue: Option<&str>,
        cached: &str,
        blocked: &str,
    ) -> Option<String> {
        choose_predicted_prefetch(&PrefetchChoice {
            model: m,
            current: "a",
            queue_next: queue,
            is_cached: &|h| h == cached,
            is_allowed: &|h| h != blocked,
            confidence: Confidence::default(),
        })
    }

    #[test]
    fn picks_the_habit_when_the_model_is_sure() {
        let m = habit(&[("b", 4), ("c", 1)]);
        assert_eq!(choose(&m, None, "", "").as_deref(), Some("b"));
        assert_eq!(choose(&m, None, "b", ""), None, "already on the device");
        assert_eq!(choose(&m, None, "", "b"), None, "blocked, and the next guess is too weak");
        assert_eq!(choose(&habit(&[("b", 1)]), None, "", ""), None, "seen only once");
    }

    #[test]
    fn trusts_the_queue_unless_the_listener_usually_leaves_it_here() {
        let m = habit(&[("b", 4), ("c", 1)]);
        assert_eq!(choose(&m, Some("b"), "", ""), None, "the queue already downloads it");
        assert_eq!(choose(&m, Some("c"), "", "").as_deref(), Some("b"));
        assert_eq!(choose(&habit(&[("b", 3), ("c", 3)]), Some("c"), "", ""), None, "a tie");
    }
}
