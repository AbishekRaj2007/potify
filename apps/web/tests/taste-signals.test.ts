import { describe, expect, it } from 'vitest';
import type { CatalogTrack } from '@swarmplay/core';
import { toSignals } from '@/lib/taste/signals';
import type { PlayLogEntry } from '@/lib/player/play-log';

const play = (over: Partial<PlayLogEntry> = {}): PlayLogEntry => ({
  at: 10,
  infohash: 'a'.repeat(40),
  title: 'T',
  sourceMix: { cache: 0, peers: 0, webseed: 0 },
  ttfaMs: null,
  rebuffers: 0,
  ...over,
});
const liked = (artist: string): { at: number; track: CatalogTrack } => ({
  at: 30,
  track: {
    id: 'x',
    title: 'L',
    artist,
    album: 'Alb',
    durationS: 1,
    infohash: 'c'.repeat(40),
    sha256: 'd'.repeat(64),
    sizeBytes: 1,
    format: 'aac',
    bitrateKbps: 1,
    license: 'CC0',
    status: 'active',
  },
});

describe('toSignals', () => {
  it('maps plays, feedback and likes to signals', () => {
    const s = toSignals(
      [play({ artist: 'A', album: 'X' })],
      [{ kind: 'skip', at: 20, infohash: 'b'.repeat(40), artist: 'B' }],
      [liked('C')],
      () => undefined,
    );
    expect(s.map((x) => [x.kind, x.artist])).toEqual([
      ['play', 'A'],
      ['skip', 'B'],
      ['like', 'C'],
    ]);
    expect(s[2]).toMatchObject({ at: 30, album: 'Alb' });
  });

  it('fills in the artist of an older play from what the device still knows', () => {
    const [s] = toSignals([play()], [], [], (h) =>
      h === 'a'.repeat(40) ? { artist: 'Found', album: 'Alb' } : undefined,
    );
    expect(s).toMatchObject({ artist: 'Found', album: 'Alb' });
  });

  it('keeps an old play of an unknown song as a play with no artist', () => {
    const [s] = toSignals([play()], [], [], () => undefined);
    expect(s).toMatchObject({ kind: 'play', artist: '', infohash: 'a'.repeat(40) });
  });

  it('prefers the artist stored with the play over a lookup', () => {
    const [s] = toSignals([play({ artist: 'Stored' })], [], [], () => ({ artist: 'Other' }));
    expect(s?.artist).toBe('Stored');
  });
});
