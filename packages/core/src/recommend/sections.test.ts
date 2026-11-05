import { describe, expect, it } from 'vitest';
import { DAY_MS } from './decay';
import { buildProfile } from './profile';
import { LIMITS, buildSections } from './sections';
import type { Candidate, Signal } from './types';

const NOW = Date.UTC(2026, 10, 5);
const song = (n: number, artist: string, over: Partial<Candidate> = {}): Candidate => ({
  infohash: n.toString(16).padStart(40, '0'),
  title: `Song ${n}`,
  artist,
  ...over,
});
const play = (c: Candidate, ageDays = 0): Signal => ({
  kind: 'play',
  at: NOW - ageDays * DAY_MS,
  infohash: c.infohash,
  artist: c.artist,
  album: c.album,
});
const ids = (s: ReturnType<typeof buildSections>) => s.map((x) => x.id);
const titles = (s: ReturnType<typeof buildSections>, id: string) =>
  s.find((x) => x.id === id)?.items.map((i) => i.item.title);

describe('buildSections', () => {
  it('gives a brand-new listener only what the swarm shares most', () => {
    const pool = [song(1, 'A', { sharers: 3 }), song(2, 'B', { sharers: 5 }), song(3, 'C')];
    const s = buildSections(pool, buildProfile([], NOW), NOW);
    expect(ids(s)).toEqual(['popular-in-swarm']);
    expect(titles(s, 'popular-in-swarm')).toEqual(['Song 2', 'Song 1']); // most shared first
  });

  it('shows nothing at all when there is nothing to say', () => {
    expect(buildSections([song(1, 'A'), song(2, 'B')], buildProfile([], NOW), NOW)).toEqual([]);
  });

  it('"Jump back in" lists what you played, most recent first', () => {
    const a = song(1, 'A');
    const b = song(2, 'B');
    const c = song(3, 'C');
    const p = buildProfile([play(a, 2), play(b, 1), play(c, 0)], NOW);
    expect(titles(buildSections([a, b, c], p, NOW), 'jump-back-in')).toEqual([
      'Song 3',
      'Song 2',
      'Song 1',
    ]);
  });

  it('"Because you played X" is built around the latest play, and never repeats that song', () => {
    const seed = song(1, 'Cover Band', { title: 'Art Tone' });
    const sameArtist = [song(2, 'Cover Band'), song(3, 'cover  BAND')];
    const stranger = song(4, 'Stranger');
    const s = buildSections([seed, ...sameArtist, stranger], buildProfile([play(seed)], NOW), NOW);
    const sec = s.find((x) => x.id === 'because-you-played');
    expect(sec?.title).toBe('Because you played Art Tone');
    expect(sec?.items.map((i) => i.item.title)).toEqual(['Song 2', 'Song 3']);
  });

  it('"More from artists you play" needs real affinity and stays varied', () => {
    const loved = Array.from({ length: 6 }, (_, i) => song(10 + i, 'Loved'));
    const other = [song(30, 'Other'), song(31, 'Other')];
    const stranger = song(40, 'Stranger');
    const heard = song(99, 'Loved');
    const likedOther = song(98, 'Other');
    const p = buildProfile([play(heard), play(heard), play(likedOther)], NOW);
    const s = buildSections([heard, likedOther, ...loved, ...other, stranger], p, NOW);
    const more = s.find((x) => x.id === 'more-from-artists');
    const perArtist = new Map<string, number>();
    for (const i of more?.items ?? [])
      perArtist.set(i.item.artist, (perArtist.get(i.item.artist) ?? 0) + 1);
    expect(Math.max(...perArtist.values())).toBeLessThanOrEqual(LIMITS.perArtist);
    expect(more?.items.map((i) => i.item.artist)).not.toContain('Stranger');
  });

  it('puts a song in one shelf only', () => {
    const a = song(1, 'A', { sharers: 4 });
    const b = song(2, 'A', { sharers: 4 });
    const c = song(3, 'A', { sharers: 4 });
    const s = buildSections([a, b, c], buildProfile([play(a), play(b)], NOW), NOW);
    const all = s.flatMap((x) => x.items.map((i) => i.item.infohash));
    expect(new Set(all).size).toBe(all.length);
  });

  it('never shows a song marked "Not interested"', () => {
    const a = song(1, 'A', { sharers: 4 });
    const b = song(2, 'A', { sharers: 4 });
    const c = song(3, 'A', { sharers: 4 });
    const hide: Signal = { kind: 'hide', at: NOW, infohash: b.infohash, artist: 'A' };
    const s = buildSections([a, b, c], buildProfile([play(a), hide], NOW), NOW);
    expect(s.flatMap((x) => x.items.map((i) => i.item.title))).not.toContain('Song 2');
  });

  it('drops a shelf with fewer than two songs', () => {
    const a = song(1, 'A');
    expect(ids(buildSections([a], buildProfile([play(a)], NOW), NOW))).toEqual([]);
  });

  it('each suggestion carries its honest reason', () => {
    const pool = [song(1, 'A', { sharers: 3 }), song(2, 'B', { sharers: 2 })];
    const s = buildSections(pool, buildProfile([], NOW), NOW);
    expect(s[0]?.items.map((i) => i.reason)).toEqual(['Shared by 3 people', 'Shared by 2 people']);
  });
});
