import { describe, expect, it } from 'vitest';
import { albumKey, normKey } from './keys';

describe('normKey', () => {
  it('ignores case, spacing and accents', () => {
    expect(normKey('  Dáft   PUNK ')).toBe('daft punk');
    expect(normKey('Beyoncé')).toBe(normKey('beyonce'));
  });
  it('treats missing names as unknown', () => {
    expect(normKey(undefined)).toBe('');
    expect(normKey(null)).toBe('');
    expect(normKey('   ')).toBe('');
  });
});

describe('albumKey', () => {
  it('is tied to the artist, so two "Greatest Hits" are different albums', () => {
    expect(albumKey('A', 'Greatest Hits')).not.toBe(albumKey('B', 'Greatest Hits'));
    expect(albumKey(' a ', 'GREATEST hits')).toBe(albumKey('A', 'Greatest Hits'));
  });
  it('is empty unless both parts are known', () => {
    expect(albumKey('A', '')).toBe('');
    expect(albumKey('', 'X')).toBe('');
    expect(albumKey('A', null)).toBe('');
  });
});
