import { describe, expect, it } from 'vitest';
import { reasonFor } from './explain';
import { buildProfile } from './profile';
import type { Candidate, Signal } from './types';

const NOW = Date.UTC(2026, 10, 5);
const cand = (over: Partial<Candidate> = {}): Candidate => ({
  infohash: 'a'.repeat(40),
  title: 'T',
  artist: 'Cover Band',
  album: 'First',
  ...over,
});
const sig = (kind: Signal['kind'], over: Partial<Signal> = {}): Signal => ({
  kind,
  at: NOW,
  infohash: 'z'.repeat(40),
  artist: 'Cover Band',
  album: 'Other',
  ...over,
});
const profile = (...s: Signal[]) => buildProfile(s, NOW);

describe('reasonFor', () => {
  it('says nothing when there is no reason', () => {
    expect(reasonFor(cand(), profile())).toBe('');
  });

  it('gives the real number of plays', () => {
    expect(reasonFor(cand(), profile(sig('play')))).toBe('You played a song by Cover Band');
    expect(reasonFor(cand(), profile(sig('play'), sig('play'), sig('play')))).toBe(
      "You've played Cover Band 3 times",
    );
  });

  it('a like beats a play count', () => {
    expect(reasonFor(cand(), profile(sig('play'), sig('play'), sig('like')))).toBe(
      'You liked a song by Cover Band',
    );
  });

  it('a skip is not a reason to recommend', () => {
    expect(reasonFor(cand(), profile(sig('skip')))).toBe('');
  });

  it('falls back to the swarm, then to "on this device"', () => {
    expect(reasonFor(cand({ artist: 'Nobody', sharers: 3 }), profile())).toBe('Shared by 3 people');
    expect(reasonFor(cand({ artist: 'Nobody', onDevice: true }), profile())).toBe('On this device');
  });

  it('does not call one sharer "shared by 1 people"', () => {
    expect(reasonFor(cand({ artist: 'Nobody', sharers: 1 }), profile())).toBe('');
  });
});
