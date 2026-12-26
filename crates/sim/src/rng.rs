//! Small seeded generator (mulberry32), so every simulation run is reproducible from its seed.

use std::f64::consts::PI;

#[derive(Debug, Clone)]
pub struct Rng(u32);

impl Rng {
    pub fn new(seed: u32) -> Self {
        Self(seed)
    }

    /// A number in [0, 1).
    pub fn unit(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x6d2b_79f5);
        let mut t = self.0;
        t = (t ^ t >> 15).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ t >> 7).wrapping_mul(t | 61));
        f64::from(t ^ t >> 14) / 4_294_967_296.0
    }

    /// A whole number from `min` to `max`, both included.
    pub fn int(&mut self, min: usize, max: usize) -> usize {
        min + (self.unit() * (max - min + 1) as f64) as usize
    }

    pub fn range(&mut self, min: f64, max: f64) -> f64 {
        min + self.unit() * (max - min)
    }

    pub fn chance(&mut self, p: f64) -> bool {
        self.unit() < p
    }

    /// The cosine half of a Box-Muller pair. `u` is a uniform sample above 0.
    pub fn normal_from(&mut self, u: f64) -> f64 {
        (-2.0 * libm::log(u)).sqrt() * libm::cos(2.0 * PI * self.unit())
    }
}

/// Zipf-like popularity over `n` items, where item 0 is the most popular.
#[derive(Debug, Clone)]
pub struct Zipf {
    weights: Vec<f64>,
    total: f64,
}

impl Zipf {
    pub fn new(n: usize) -> Self {
        let weights: Vec<f64> = (1..=n).map(|i| 1.0 / libm::pow(i as f64, 1.1)).collect();
        let total = weights.iter().sum();
        Self { weights, total }
    }

    pub fn pick(&self, rng: &mut Rng) -> usize {
        let mut r = rng.unit() * self.total;
        let hit = self.weights.iter().position(|w| {
            r -= w;
            r <= 0.0
        });
        hit.unwrap_or(self.weights.len() - 1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gives_the_same_numbers_as_the_typescript_generator() {
        let mut r = Rng::new(42);
        let got = [r.unit(), r.unit(), r.unit()];
        assert_eq!(got, [0.6011037519201636, 0.44829055899754167, 0.8524657934904099]);
    }

    #[test]
    fn whole_numbers_cover_both_ends() {
        let mut r = Rng::new(1);
        let seen: std::collections::BTreeSet<_> = (0..200).map(|_| r.int(3, 6)).collect();
        assert!(seen.into_iter().eq(3..=6));
    }

    #[test]
    fn popular_items_are_picked_more_often() {
        let (z, mut r) = (Zipf::new(10), Rng::new(1));
        let mut n = [0; 10];
        (0..5000).for_each(|_| n[z.pick(&mut r)] += 1);
        assert!(n[0] > n[4] && n[4] > n[9] && n[9] > 0);
    }
}
