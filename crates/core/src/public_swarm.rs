//! The public swarm: everyone who opts in shares one logical lobby, split into numbered rooms ("shards").
//! A WebRTC mesh gets heavy past a few dozen peers, so a shard is capped and newcomers move on to the next
//! one. Only catalog gossip depends on shards; song rooms are global.
//!
//! The other side is a stranger, so everything it can make us store or do is limited.

use std::{collections::HashMap, time::Duration};

use tokio::time::sleep;
use tokio_util::sync::CancellationToken;

pub const PUBLIC_SHARD_CAP: usize = 24;
/// How many shards we ever try. It bounds the relay subscriptions a device could create.
pub const PUBLIC_MAX_SHARDS: usize = 64;

/// Catalogs from different publishers kept from the public swarm.
pub const PUBLIC_MAX_CHANNELS: usize = 100;
/// Songs accepted from one public catalog. Nearby catalogs may have 300; strangers get less.
pub const PUBLIC_MAX_TRACKS_PER_CHANNEL: usize = 100;
/// Catalog messages accepted from one peer: a burst, then a slow refill.
pub const PUBLIC_BURST: u32 = 5;
pub const PUBLIC_REFILL_PER_MINUTE: u32 = 6;

pub fn public_room_id(shard: usize) -> String {
    format!("public:{shard}")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShardMove {
    Stay,
    Up,
    Down,
}

/// Where to be, decided once a shard has had time to settle. `peers` is how many others we see here, and
/// `below` how many devices the shard below had when we last looked.
///
/// - full: up
/// - nearly empty, and the shard below has room: down, so shards consolidate as people leave
/// - otherwise: stay
pub fn decide_shard(shard: usize, peers: usize, below: Option<usize>, cap: usize) -> ShardMove {
    if peers + 1 > cap && shard + 1 < PUBLIC_MAX_SHARDS {
        ShardMove::Up
    } else if shard > 0 && peers < cap / 4 && below.unwrap_or(0) + peers < cap {
        ShardMove::Down
    } else {
        ShardMove::Stay
    }
}

/// Token bucket: [`take`](Self::take) is true while the sender is within its rate.
#[derive(Debug, Clone)]
pub struct RateLimiter {
    burst: f64,
    refill_per_ms: f64,
    tokens: f64,
    last: i64,
}

impl RateLimiter {
    pub fn new(burst: u32, refill_per_ms: f64, now: i64) -> Self {
        let burst = f64::from(burst);
        Self { burst, refill_per_ms, tokens: burst, last: now }
    }

    /// The limit for one peer of the public swarm.
    pub fn for_public_peer(now: i64) -> Self {
        Self::new(PUBLIC_BURST, f64::from(PUBLIC_REFILL_PER_MINUTE) / 60_000.0, now)
    }

    pub fn take(&mut self, now: i64) -> bool {
        let refill = (now - self.last) as f64 * self.refill_per_ms;
        self.tokens = (self.tokens + refill).min(self.burst);
        self.last = now;
        let ok = self.tokens >= 1.0;
        if ok {
            self.tokens -= 1.0;
        }
        ok
    }
}

/// A joined room. Dropping it leaves the room.
pub trait JoinedRoom {
    /// How many other peers are connected now.
    fn peer_count(&self) -> usize;
}

#[derive(Debug, Clone)]
pub struct PublicSwarmOptions {
    /// A shard needs a few seconds before its peers have connected. Only then does its size mean anything.
    pub settle: Duration,
    /// How often to look again after that: people come and go.
    pub recheck: Duration,
    pub cap: usize,
}

impl Default for PublicSwarmOptions {
    fn default() -> Self {
        Self {
            settle: Duration::from_secs(6),
            recheck: Duration::from_secs(60),
            cap: PUBLIC_SHARD_CAP,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SwarmEvent {
    /// We are in this shard and see this many other peers.
    At {
        shard: usize,
        peers: usize,
    },
    JoinFailed(String),
}

/// Keep this device in one public room until `cancel` fires, moving between shards by [`decide_shard`]. If a
/// room cannot be joined, it tries again after the settle time.
pub async fn run_public_swarm<R: JoinedRoom>(
    join: impl AsyncFn(String) -> Result<R, String>,
    opts: &PublicSwarmOptions,
    cancel: &CancellationToken,
    mut on_event: impl FnMut(SwarmEvent),
) {
    let stay_in_the_swarm = async {
        let mut shard = 0;
        // The last head count per shard, so we do not drop into one that was full.
        let mut seen: HashMap<usize, usize> = HashMap::new();
        loop {
            let room = match join(public_room_id(shard)).await {
                Ok(room) => room,
                Err(e) => {
                    on_event(SwarmEvent::JoinFailed(e));
                    sleep(opts.settle).await;
                    continue;
                }
            };
            on_event(SwarmEvent::At { shard, peers: room.peer_count() });
            let mut wait = opts.settle;
            shard = loop {
                sleep(wait).await;
                wait = opts.recheck;
                let peers = room.peer_count();
                seen.insert(shard, peers + 1);
                on_event(SwarmEvent::At { shard, peers });
                let below = shard.checked_sub(1).and_then(|s| seen.get(&s)).copied();
                match decide_shard(shard, peers, below, opts.cap) {
                    ShardMove::Up => break shard + 1,
                    ShardMove::Down => break shard - 1,
                    ShardMove::Stay => {}
                }
            };
        }
    };
    tokio::select! {
        () = cancel.cancelled() => {}
        () = stay_in_the_swarm => {}
    }
}

#[cfg(test)]
mod tests {
    use std::{cell::RefCell, rc::Rc};

    use super::*;

    fn decide(shard: usize, peers: usize, below: Option<usize>) -> ShardMove {
        decide_shard(shard, peers, below, PUBLIC_SHARD_CAP)
    }

    #[test]
    fn stays_while_there_is_room_and_moves_up_when_full() {
        assert_eq!(decide(0, 5, None), ShardMove::Stay);
        assert_eq!(decide(0, PUBLIC_SHARD_CAP - 1, None), ShardMove::Stay, "we are the 24th");
        assert_eq!(decide(0, PUBLIC_SHARD_CAP, None), ShardMove::Up);
        assert_eq!(decide(PUBLIC_MAX_SHARDS - 1, 99, None), ShardMove::Stay);
    }

    #[test]
    fn drops_back_when_nearly_alone_and_the_lower_shard_has_room() {
        assert_eq!(decide(2, 1, Some(10)), ShardMove::Down);
        assert_eq!(decide(2, 1, Some(PUBLIC_SHARD_CAP)), ShardMove::Stay);
        assert_eq!(decide(0, 0, None), ShardMove::Stay);
    }

    #[test]
    fn sequential_arrivals_fill_shards_in_order_within_the_cap() {
        let mut size = [0; PUBLIC_MAX_SHARDS];
        for _ in 0..200 {
            let free = (0..).find(|s| decide(*s, size[*s], None) != ShardMove::Up).unwrap();
            size[free] += 1;
        }
        assert!(size.iter().all(|n| *n <= PUBLIC_SHARD_CAP));
        assert_eq!(size.iter().filter(|n| **n > 0).count(), 200usize.div_ceil(PUBLIC_SHARD_CAP));
    }

    #[test]
    fn a_flooding_peer_gets_a_burst_then_a_slow_refill() {
        let mut r = RateLimiter::for_public_peer(0);
        assert_eq!((0..100).filter(|_| r.take(0)).count(), PUBLIC_BURST as usize);
        assert!(r.take(10_000) && !r.take(10_000), "one more after 10 s");
        assert_eq!((0..100).filter(|_| r.take(1_000_000_000)).count(), PUBLIC_BURST as usize);
    }

    // ---- the coordinator, in a fake world where the test sets each room's head count ----

    type Counts = Rc<RefCell<HashMap<String, usize>>>;
    type Log = Rc<RefCell<Vec<String>>>;

    struct Room {
        name: String,
        counts: Counts,
        log: Log,
    }
    impl JoinedRoom for Room {
        fn peer_count(&self) -> usize {
            self.counts.borrow().get(&self.name).copied().unwrap_or(0)
        }
    }
    impl Drop for Room {
        fn drop(&mut self) {
            self.log.borrow_mut().push(format!("left {}", self.name));
        }
    }

    /// Run for this many seconds and return the joins and leaves.
    async fn run(counts: &[(&str, usize)], seconds: u64, fail_first: bool) -> Vec<String> {
        let counts: Counts =
            Rc::new(RefCell::new(counts.iter().map(|(k, n)| (k.to_string(), *n)).collect()));
        let log = Log::default();
        let fail = RefCell::new(fail_first);
        let join = async |name: String| {
            if fail.replace(false) {
                return Err("offline".to_owned());
            }
            log.borrow_mut().push(name.clone());
            Ok(Room { name, counts: counts.clone(), log: log.clone() })
        };
        let opts = PublicSwarmOptions {
            settle: Duration::from_secs(1),
            recheck: Duration::from_secs(10),
            cap: 4,
        };
        let cancel = CancellationToken::new();
        let stop = async {
            sleep(Duration::from_millis(seconds * 1000 + 500)).await;
            cancel.cancel();
        };
        tokio::join!(run_public_swarm(join, &opts, &cancel, |_| {}), stop);
        log.take()
    }

    #[tokio::test(start_paused = true)]
    async fn stays_in_shard_0_when_there_is_room_and_leaves_on_stop() {
        assert_eq!(run(&[("public:0", 2)], 60, false).await, ["public:0", "left public:0"]);
    }

    #[tokio::test(start_paused = true)]
    async fn walks_up_past_full_shards_and_leaves_each_one() {
        let log = run(&[("public:0", 4), ("public:1", 4), ("public:2", 1)], 60, false).await;
        let want =
            ["public:0", "left public:0", "public:1", "left public:1", "public:2", "left public:2"];
        assert_eq!(log, want, "alone up there, but the shard below was full, so it does not flap");
    }

    #[tokio::test(start_paused = true)]
    async fn tries_again_when_joining_fails() {
        assert_eq!(run(&[], 5, true).await, ["public:0", "left public:0"]);
    }
}
