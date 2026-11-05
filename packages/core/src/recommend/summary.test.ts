import { describe, expect, it } from 'vitest';
import { buildProfile } from './profile';
import { topArtists } from './summary';
import type { Signal } from './types';

const NOW = Date.UTC(2026, 10, 5);
const sig = (kind: Signal['kind'], artist: string, n = 1): Signal => ({
  kind,
  at: NOW,
  infohash: n.toString(16).padStart(40, '0'),
  artist,
});

describe('topArtists', () => {
  it('lists the artists you lean towards, strongest first, with real counts', () => {
    const p = buildProfile(
      [
        sig('play', 'Quiet', 1),
        sig('play', 'Loud', 2),
        sig('play', 'Loud', 3),
        sig('like', 'Loud', 4),
      ],
      NOW,
    );
    const top = topArtists(p);
    expect(top.map((a) => a.name)).toEqual(['Loud', 'Quiet']);
    expect(top[0]).toMatchObject({ plays: 2, likes: 1 });
  });

  it('shows the artist as it was written, whatever the capitalisation used to match it', () => {
    const p = buildProfile([sig('play', ' Daft  Punk '), sig('play', 'daft punk')], NOW);
    expect(topArtists(p)[0]?.name).toBe('daft punk'); // the latest spelling, trimmed
  });

  it('leaves out artists you skip, and respects the limit', () => {
    const p = buildProfile(
      [sig('skip', 'Skipped'), sig('play', 'A'), sig('play', 'B'), sig('play', 'C')],
      NOW,
    );
    expect(topArtists(p).map((a) => a.name)).not.toContain('Skipped');
    expect(topArtists(p, 2)).toHaveLength(2);
    expect(topArtists(p, 0)).toEqual([]);
  });

  it('is empty for a new listener', () => {
    expect(topArtists(buildProfile([], NOW))).toEqual([]);
  });
});
