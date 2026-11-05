import { describe, expect, it } from 'vitest';
import { alreadySharedNote } from '@/lib/publisher/share-note';

describe('alreadySharedNote', () => {
  it('says nothing when nobody else shared it', () => {
    expect(alreadySharedNote(0)).toBe('');
  });
  it('says so for one song and for several', () => {
    expect(alreadySharedNote(1)).toBe(' 1 was already shared by others, so you now help serve it.');
    expect(alreadySharedNote(3)).toBe(
      ' 3 were already shared by others, so you now help serve them.',
    );
  });
});
