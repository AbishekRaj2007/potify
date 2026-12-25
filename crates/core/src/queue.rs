//! The play queue: shuffle, repeat, next and previous.

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum RepeatMode {
    #[default]
    Off,
    All,
    One,
}

impl RepeatMode {
    /// The next mode when the listener presses the repeat button.
    pub fn cycle(self) -> Self {
        match self {
            Self::Off => Self::All,
            Self::All => Self::One,
            Self::One => Self::Off,
        }
    }
}

/// A source of random numbers in [0, 1). Injected, so tests are deterministic.
pub type Rng<'a> = &'a mut dyn FnMut() -> f64;

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Queue {
    ids: Vec<String>,
    /// Playback order as indexes into `ids` (0, 1, 2 ... unless shuffled).
    order: Vec<usize>,
    /// Position within `order`. `None` means nothing is playing.
    pos: Option<usize>,
    shuffle: bool,
    pub repeat: RepeatMode,
}

/// Fisher-Yates over `0..n`, with `first` kept at the front.
fn shuffled(n: usize, first: Option<usize>, rng: Rng) -> Vec<usize> {
    let mut rest: Vec<usize> = (0..n).filter(|i| Some(*i) != first).collect();
    for i in (1..rest.len()).rev() {
        rest.swap(i, (rng() * (i + 1) as f64) as usize);
    }
    first.into_iter().chain(rest).collect()
}

impl Queue {
    pub fn new() -> Self {
        Self::default()
    }

    /// Replace the songs and start at `start`. Shuffle and repeat stay as they are.
    pub fn set(&mut self, ids: Vec<String>, start: usize, rng: Rng) {
        let n = ids.len();
        self.ids = ids;
        if n == 0 {
            self.order.clear();
            self.pos = None;
            return;
        }
        let start = start.min(n - 1);
        if self.shuffle {
            self.order = shuffled(n, Some(start), rng);
            self.pos = Some(0);
        } else {
            self.order = (0..n).collect();
            self.pos = Some(start);
        }
    }

    fn id_at(&self, pos: usize) -> Option<&str> {
        self.order.get(pos).map(|i| self.ids[*i].as_str())
    }

    pub fn current(&self) -> Option<&str> {
        self.pos.and_then(|p| self.id_at(p))
    }

    /// The songs in the order they play.
    pub fn in_order(&self) -> impl Iterator<Item = &str> {
        self.order.iter().map(|i| self.ids[*i].as_str())
    }

    pub fn is_shuffled(&self) -> bool {
        self.shuffle
    }

    fn after_current(&self) -> usize {
        self.pos.map_or(0, |p| p + 1)
    }

    /// What plays after the current song when it ends by itself. `None` at the end with repeat off.
    pub fn peek_next(&self) -> Option<&str> {
        match self.repeat {
            RepeatMode::One => self.current(),
            RepeatMode::All => self.id_at(self.after_current()).or_else(|| self.id_at(0)),
            RepeatMode::Off => self.id_at(self.after_current()),
        }
    }

    /// The song ended by itself: repeat-one plays it again.
    pub fn advance(&mut self) {
        if self.repeat != RepeatMode::One {
            self.skip();
        }
    }

    /// The listener pressed "next", which always moves on.
    pub fn skip(&mut self) {
        let next = self.after_current();
        let wraps = self.repeat != RepeatMode::Off && !self.order.is_empty();
        self.pos = if next < self.order.len() { Some(next) } else { wraps.then_some(0) };
    }

    pub fn prev(&mut self) {
        let Some(last) = self.order.len().checked_sub(1) else { return };
        self.pos = Some(match self.pos {
            Some(p) if p > 0 => p - 1,
            _ if self.repeat == RepeatMode::All => last,
            _ => 0,
        });
    }

    /// Add a song at the end.
    pub fn enqueue(&mut self, id: impl Into<String>) {
        self.order.push(self.ids.len());
        self.ids.push(id.into());
    }

    /// Add a song right after the current one.
    pub fn play_next(&mut self, id: impl Into<String>) {
        self.order.insert(self.after_current(), self.ids.len());
        self.ids.push(id.into());
    }

    /// Remove the song at a position of the playback order.
    pub fn remove_at(&mut self, order_pos: usize) {
        if order_pos >= self.order.len() {
            return;
        }
        let idx = self.order.remove(order_pos);
        self.ids.remove(idx);
        for i in self.order.iter_mut().filter(|i| **i > idx) {
            *i -= 1;
        }
        let last = self.order.len().checked_sub(1);
        self.pos = match (self.pos, last) {
            (Some(p), Some(_)) if order_pos < p => Some(p - 1),
            (Some(p), Some(last)) => Some(p.min(last)),
            _ => None,
        };
    }

    /// Turn shuffle on or off. The current song keeps playing.
    pub fn set_shuffle(&mut self, on: bool, rng: Rng) {
        if on == self.shuffle {
            return;
        }
        let current = self.pos.and_then(|p| self.order.get(p).copied());
        self.shuffle = on;
        if on {
            self.order = shuffled(self.ids.len(), current, rng);
            self.pos = current.map(|_| 0);
        } else {
            self.order = (0..self.ids.len()).collect();
            self.pos = current;
        }
    }
}

#[cfg(test)]
mod tests {
    use proptest::prelude::*;

    use super::*;

    /// A small deterministic generator (Lehmer).
    fn seeded(mut seed: u64) -> impl FnMut() -> f64 {
        move || {
            seed = seed * 16807 % 2_147_483_647;
            (seed - 1) as f64 / 2_147_483_646.0
        }
    }

    fn queue(ids: &[&str], start: usize) -> Queue {
        let mut q = Queue::new();
        q.set(ids.iter().map(|s| s.to_string()).collect(), start, &mut seeded(1));
        q
    }

    #[test]
    fn walks_forward_and_stops_at_the_end_when_repeat_is_off() {
        let mut q = queue(&["a", "b", "c"], 0);
        assert_eq!(q.current(), Some("a"));
        q.advance();
        q.advance();
        assert_eq!((q.current(), q.peek_next()), (Some("c"), None));
        q.advance();
        assert_eq!(q.current(), None);
    }

    #[test]
    fn repeat_all_wraps_and_repeat_one_replays_only_when_the_song_ends_by_itself() {
        let mut q = queue(&["a", "b", "c"], 2);
        q.repeat = RepeatMode::All;
        assert_eq!(q.peek_next(), Some("a"));
        q.advance();
        assert_eq!(q.current(), Some("a"));
        q.repeat = RepeatMode::One;
        q.advance();
        assert_eq!(q.current(), Some("a"));
        q.skip();
        assert_eq!(q.current(), Some("b"));
    }

    #[test]
    fn prev_stops_at_the_start_or_wraps_with_repeat_all() {
        let mut q = queue(&["a", "b"], 1);
        q.prev();
        q.prev();
        assert_eq!(q.current(), Some("a"));
        q.repeat = RepeatMode::All;
        q.prev();
        assert_eq!(q.current(), Some("b"));
    }

    #[test]
    fn unshuffle_keeps_playing_the_same_song() {
        let mut q = queue(&["a", "b", "c", "d"], 2);
        q.set_shuffle(true, &mut seeded(7));
        q.advance();
        let current = q.current().unwrap().to_owned();
        q.set_shuffle(false, &mut seeded(7));
        assert_eq!(q.current(), Some(current.as_str()));
        assert_eq!(q.in_order().collect::<Vec<_>>(), ["a", "b", "c", "d"]);
    }

    #[test]
    fn play_next_inserts_after_the_current_song_and_remove_keeps_the_position() {
        let mut q = queue(&["a", "b", "c"], 1);
        q.play_next("z");
        q.enqueue("end");
        assert_eq!(q.in_order().collect::<Vec<_>>(), ["a", "b", "z", "c", "end"]);
        q.remove_at(2);
        assert_eq!(q.peek_next(), Some("c"));
        q.remove_at(0); // before the current song
        assert_eq!(q.current(), Some("b"));
        q.remove_at(99);
        (0..3).for_each(|_| q.remove_at(0));
        assert_eq!(q, Queue::new());
    }

    #[test]
    fn an_empty_queue_never_panics() {
        for repeat in [RepeatMode::Off, RepeatMode::All, RepeatMode::One] {
            let mut q = Queue { repeat, ..Queue::new() };
            q.skip();
            q.advance();
            q.prev();
            q.set_shuffle(true, &mut seeded(1));
            assert_eq!((q.current(), q.peek_next()), (None, None));
        }
    }

    proptest! {
        #[test]
        fn shuffle_keeps_the_current_song_first_and_is_a_permutation(n in 1..=30usize, seed in 1..1_000_000u64) {
            let ids: Vec<String> = (0..n).map(|i| i.to_string()).collect();
            let mut q = Queue::new();
            q.set(ids.clone(), n / 2, &mut seeded(seed));
            q.set_shuffle(true, &mut seeded(seed));
            prop_assert_eq!(q.current(), Some(ids[n / 2].as_str()));
            prop_assert_eq!(q.in_order().next(), q.current());
            let mut order = q.order.clone();
            order.sort_unstable();
            prop_assert!(order.into_iter().eq(0..n));
        }
    }
}
