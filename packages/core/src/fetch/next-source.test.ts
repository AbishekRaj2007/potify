import { describe, expect, it } from 'vitest';
import { nextWebSource } from './next-source';

const t = { webSeedUrl: 'https://a/s', mirrors: ['https://b/s', 'https://c/s'] };

describe('nextWebSource', () => {
  it('moves to the next source in order', () => {
    expect(nextWebSource(t, 'https://a/s', new Set(['https://a/s']))).toBe('https://b/s');
    expect(nextWebSource(t, 'https://b/s', new Set(['https://a/s', 'https://b/s']))).toBe(
      'https://c/s',
    );
  });
  it('wraps to an earlier source that was not tried yet', () => {
    expect(nextWebSource(t, 'https://b/s', new Set(['https://b/s']))).toBe('https://c/s');
    expect(nextWebSource(t, 'https://c/s', new Set(['https://b/s', 'https://c/s']))).toBe(
      'https://a/s',
    );
  });
  it('stops once every source was tried', () => {
    expect(
      nextWebSource(t, 'https://c/s', new Set(['https://a/s', 'https://b/s', 'https://c/s'])),
    ).toBeNull();
  });
  it('does nothing when the element was not playing a web source', () => {
    expect(nextWebSource(t, 'blob:http://app/123', new Set())).toBeNull();
    expect(
      nextWebSource({ webSeedUrl: 'https://a/s' }, 'https://a/s', new Set(['https://a/s'])),
    ).toBeNull();
  });
});
