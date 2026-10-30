import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import * as q from './queue';

const seeded = (seed: number) => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

describe('queue', () => {
  const base = () => q.setQueue(q.emptyQueue(), ['a', 'b', 'c'], 0);
  it('walks forward and stops at the end when repeat is off', () => {
    let s = base();
    expect(q.currentId(s)).toBe('a');
    s = q.next(s, true);
    s = q.next(s, true);
    expect(q.currentId(s)).toBe('c');
    expect(q.peekNext(s)).toBeNull();
    expect(q.currentId(q.next(s, true))).toBeNull();
  });
  it('repeat all wraps, repeat one replays on auto-advance but skips on manual next', () => {
    let s: q.QueueState = { ...base(), repeat: 'all', pos: 2 };
    expect(q.currentId(q.next(s, true))).toBe('a');
    s = { ...base(), repeat: 'one' };
    expect(q.currentId(q.next(s, true))).toBe('a');
    expect(q.currentId(q.next(s, false))).toBe('b');
  });
  it('shuffle keeps the current track first and is a permutation', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 30 }), fc.integer({ min: 1, max: 1e6 }), (n, seed) => {
        const ids = Array.from({ length: n }, (_, i) => String(i));
        let s = q.setQueue(q.emptyQueue(), ids, Math.floor(n / 2));
        const cur = q.currentId(s);
        s = q.setShuffle(s, true, seeded(seed));
        return (
          q.currentId(s) === cur &&
          [...s.order].sort((a, b) => a - b).join() === ids.map((_, i) => i).join()
        );
      }),
    );
  });
  it('unshuffle keeps playing the same track', () => {
    let s = q.setQueue(q.emptyQueue(), ['a', 'b', 'c', 'd'], 2);
    s = q.setShuffle(s, true, seeded(7));
    const cur = q.currentId(s);
    s = q.setShuffle(s, false);
    expect(q.currentId(s)).toBe(cur);
  });
  it('playNext inserts after the current track; removeAt keeps position sane', () => {
    let s = q.playNext(base(), 'z');
    expect(q.peekNext(s)).toBe('z');
    s = q.removeAt(s, 1);
    expect(q.peekNext(s)).toBe('b');
  });
});
