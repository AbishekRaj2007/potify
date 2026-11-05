export const DAY_MS = 24 * 60 * 60 * 1000;

/** A signal loses half its weight every 30 days: taste drifts, so last year's habit should not outvote this week's. */
export const HALF_LIFE_MS = 30 * DAY_MS;

/**
 * Weight of a signal that is `ageMs` old, from 1 (now) towards 0. A signal from the future (a wrong clock) counts as
 * brand new rather than being boosted, and anything that is not a finite number counts for nothing.
 */
export function recencyWeight(ageMs: number, halfLifeMs: number = HALF_LIFE_MS): number {
  if (!Number.isFinite(ageMs) || !Number.isFinite(halfLifeMs) || halfLifeMs <= 0) return 0;
  if (ageMs <= 0) return 1;
  return Math.pow(0.5, ageMs / halfLifeMs);
}
