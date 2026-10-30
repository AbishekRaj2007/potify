import { describe, expect, it } from 'vitest';
import { chooseEvictions } from './eviction';
import { evictionScore } from './scoring';
import type { LocalTrack } from '../types';

const DAY = 86_400_000;
const now = 100 * DAY;
const t = (id: string, over: Partial<LocalTrack> = {}): LocalTrack => ({
  infohash: id,
  sizeBytes: 10,
  complete: true,
  pool: 'hot',
  lastPlayedAt: now,
  playCount: 1,
  addedAt: 0,
  ...over,
});

describe('eviction scoring', () => {
  it('rare tracks outrank common ones with equal recency/frequency', () => {
    const rare = evictionScore(t('a', { seederCountHint: 0 }), now, 10);
    const common = evictionScore(t('b', { seederCountHint: 50 }), now, 10);
    expect(rare).toBeGreaterThan(common);
  });
  it('recent beats stale; frequent beats rare plays', () => {
    expect(evictionScore(t('a'), now, 10)).toBeGreaterThan(
      evictionScore(t('b', { lastPlayedAt: now - 30 * DAY }), now, 10),
    );
    expect(evictionScore(t('a', { playCount: 9 }), now, 10)).toBeGreaterThan(
      evictionScore(t('b', { playCount: 0 }), now, 10),
    );
  });
  it('scored policy evicts the lowest score first and skips pinned/protected', () => {
    const tracks = [
      t('old-common', { lastPlayedAt: now - 60 * DAY, seederCountHint: 40, playCount: 0 }),
      t('old-rare', { lastPlayedAt: now - 60 * DAY, seederCountHint: 0, playCount: 0 }),
      t('pinned', { pool: 'pinned', lastPlayedAt: 0 }),
      t('playing', { lastPlayedAt: 0 }),
    ];
    const out = chooseEvictions({
      tracks,
      protectedHashes: new Set(['playing']),
      evictablePools: ['hot', 'donated'],
      bytesNeeded: 15,
      policy: 'scored',
      now,
    });
    expect(out).toEqual(['old-common', 'old-rare']);
  });
  it('purges incomplete downloads and donated tracks before complete hot ones', () => {
    const tracks = [t('hot'), t('partial', { complete: false }), t('donated', { pool: 'donated' })];
    const out = chooseEvictions({
      tracks,
      protectedHashes: new Set(),
      evictablePools: ['hot', 'donated'],
      bytesNeeded: 25,
      policy: 'lru',
      now,
    });
    expect(out.slice(0, 2).sort()).toEqual(['donated', 'partial']);
  });
});
