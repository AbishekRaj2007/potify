pub const DAY_MS: f64 = 24.0 * 60.0 * 60.0 * 1000.0;

/// A signal loses half its weight every 30 days: last year's habit should not outvote this week's.
pub const HALF_LIFE_MS: f64 = 30.0 * DAY_MS;

/// Weight of a signal that is `age_ms` old, from 1 (now) towards 0. A signal from the future (a wrong clock)
/// counts as new, and an age that is not a finite number counts for nothing.
pub fn recency_weight(age_ms: f64, half_life_ms: f64) -> f64 {
    if !age_ms.is_finite() || !half_life_ms.is_finite() || half_life_ms <= 0.0 {
        0.0
    } else if age_ms <= 0.0 {
        1.0
    } else {
        libm::pow(0.5, age_ms / half_life_ms)
    }
}

#[cfg(test)]
mod tests {
    use proptest::prelude::*;

    use super::*;

    #[test]
    fn halves_with_each_half_life() {
        let w = |n| recency_weight(n * HALF_LIFE_MS, HALF_LIFE_MS);
        assert_eq!([w(0.0), w(1.0), w(2.0)], [1.0, 0.5, 0.25]);
        assert_eq!(
            recency_weight(-5.0 * DAY_MS, HALF_LIFE_MS),
            1.0,
            "a wrong clock is never a boost"
        );
    }

    #[test]
    fn counts_nothing_for_values_that_are_not_numbers() {
        assert_eq!(recency_weight(f64::NAN, HALF_LIFE_MS), 0.0);
        assert_eq!(recency_weight(f64::INFINITY, HALF_LIFE_MS), 0.0);
        assert_eq!(recency_weight(DAY_MS, 0.0), 0.0);
    }

    proptest! {
        #[test]
        fn stays_in_range_and_never_grows_with_age(age in 0.0..3650.0 * DAY_MS, extra in 0.0..365.0 * DAY_MS) {
            let (a, b) = (recency_weight(age, HALF_LIFE_MS), recency_weight(age + extra, HALF_LIFE_MS));
            prop_assert!((0.0..=1.0).contains(&a) && b <= a);
        }
    }
}
