import { describe, expect, it } from 'vitest';
import { DAY_MS } from './decay';
import { buildProfile } from './profile';
import type { Signal } from './types';

const NOW = Date.UTC(2026, 10, 5);
const sig = (kind: Signal['kind'], over: Partial<Signal> = {}): Signal => ({
  kind,
  at: NOW,
  infohash: 'a'.repeat(40),
  artist: 'Cover Band',
  album: 'First',
  ...over,
});

describe('buildProfile', () => {
  it('starts empty for a new listener', () => {
    const p = buildProfile([], NOW);
    expect(p.signalCount).toBe(0);
    expect(p.artists.size).toBe(0);
  });

  it('adds up plays per artist, album and song, and counts them honestly', () => {
    const p = buildProfile(
      [sig('play'), sig('play', { infohash: 'b'.repeat(40) }), sig('play')],
      NOW,
    );
    expect(p.artists.get('cover band')).toBeCloseTo(3);
    expect(p.albums.get('cover band|first')).toBeCloseTo(3);
    expect(p.songs.get('a'.repeat(40))).toBeCloseTo(2);
    expect(p.artistPlays.get('cover band')).toBe(3);
  });

  it('weighs a like above a play, and a skip below zero', () => {
    expect(buildProfile([sig('like')], NOW).artists.get('cover band')).toBeGreaterThan(
      buildProfile([sig('play')], NOW).artists.get('cover band') ?? 0,
    );
    expect(buildProfile([sig('skip')], NOW).artists.get('cover band')).toBeLessThan(0);
  });

  it('lets old signals fade', () => {
    const old = buildProfile([sig('play', { at: NOW - 60 * DAY_MS })], NOW);
    expect(old.artists.get('cover band')).toBeCloseTo(0.25);
  });

  it('remembers hidden songs and the latest play of each song', () => {
    const p = buildProfile(
      [
        sig('play', { at: NOW - 3 * DAY_MS }),
        sig('play', { at: NOW - DAY_MS }),
        sig('hide', { infohash: 'c'.repeat(40) }),
      ],
      NOW,
    );
    expect(p.lastPlayed.get('a'.repeat(40))).toBe(NOW - DAY_MS);
    expect(p.hidden.has('c'.repeat(40))).toBe(true);
  });

  it('"Not interested" hides that song only: the artist and album keep their score', () => {
    const p = buildProfile([sig('like'), sig('hide', { infohash: 'd'.repeat(40) })], NOW);
    expect(p.artists.get('cover band')).toBeCloseTo(3);
    expect(p.albums.get('cover band|first')).toBeCloseTo(3);
    expect(p.hidden.has('d'.repeat(40))).toBe(true);
    expect(p.songs.get('d'.repeat(40))).toBeLessThan(0);
  });

  it('ignores damaged rows and treats a missing artist as unknown', () => {
    const p = buildProfile(
      [sig('play', { infohash: '' }), sig('play', { at: Number.NaN }), sig('play', { artist: '' })],
      NOW,
    );
    expect(p.signalCount).toBe(1);
    expect(p.artists.size).toBe(0);
    expect(p.songs.size).toBe(1);
  });

  it('matches artists whatever their capitalisation', () => {
    const p = buildProfile([sig('play', { artist: 'COVER band ' }), sig('play')], NOW);
    expect(p.artistPlays.get('cover band')).toBe(2);
  });
});
