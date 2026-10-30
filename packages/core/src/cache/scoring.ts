import type { LocalTrack } from '../types';

export interface ScoreConfig {
  halfLifeMs: number;
  wRecency: number;
  wFreq: number;
  wRarity: number;
}

/** Weights from plan.md section 5. They live in config so the simulator can sweep them. */
export const DEFAULT_SCORE_CONFIG: ScoreConfig = {
  halfLifeMs: 7 * 24 * 60 * 60 * 1000,
  wRecency: 0.5,
  wFreq: 0.3,
  wRarity: 0.2,
};

/**
 * Eviction score: the LOWEST score is evicted first.
 *   recency = exp(-(now - lastPlayedAt) / HALF_LIFE)
 *   freq    = log(1 + playCount) / log(1 + maxPlayCount)
 *   rarity  = 1 / (1 + seederCountHint)   // rare tracks are worth keeping
 */
export function evictionScore(
  t: LocalTrack,
  now: number,
  maxPlayCount: number,
  cfg: ScoreConfig = DEFAULT_SCORE_CONFIG,
): number {
  const age = Math.max(0, now - t.lastPlayedAt);
  const recency = Math.exp(-age / cfg.halfLifeMs);
  const freq = maxPlayCount > 0 ? Math.log1p(t.playCount) / Math.log1p(maxPlayCount) : 0;
  const rarity = 1 / (1 + Math.max(0, t.seederCountHint ?? 0));
  return cfg.wRecency * recency + cfg.wFreq * freq + cfg.wRarity * rarity;
}

/** Phase 3a policy: plain LRU. Older lastPlayedAt => lower score => evicted first. */
export const lruScore = (t: LocalTrack): number => t.lastPlayedAt;
