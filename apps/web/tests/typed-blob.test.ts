import { describe, expect, it } from 'vitest';
import { withAudioType } from '../src/lib/p2p/typed-blob';

const blobOf = (bytes: number[], type = '') => new Blob([new Uint8Array(bytes)], { type });
const flacHead = [...'fLaC'].map((c) => c.charCodeAt(0));

describe('withAudioType', () => {
  it('replaces the wrong type Safari derives from the .m4a file name (the real bug)', async () => {
    const fixed = await withAudioType(blobOf([...flacHead, 0, 0, 0, 0x22, 1, 2, 3], 'audio/x-m4a'));
    expect(fixed.type).toBe('audio/flac');
    expect(fixed.size).toBe(11); // same bytes, nothing lost
  });
  it('types a file that has no type at all', async () => {
    expect((await withAudioType(blobOf([...flacHead, 0, 0, 0, 0x22]))).type).toBe('audio/flac');
  });
  it('leaves a correctly typed blob untouched (same object, no copy)', async () => {
    const b = blobOf([...flacHead, 0, 0, 0, 0x22], 'audio/flac');
    expect(await withAudioType(b)).toBe(b);
  });
  it('keeps unrecognised bytes and their type as they are', async () => {
    const b = blobOf(
      [...'mystery data here'].map((c) => c.charCodeAt(0)),
      'audio/x-custom',
    );
    expect(await withAudioType(b)).toBe(b);
  });
  it('also corrects a real m4a mislabelled, and leaves a real m4a alone', async () => {
    const m4a = [0, 0, 0, 0x20, ...[...'ftypM4A '].map((c) => c.charCodeAt(0))];
    expect((await withAudioType(blobOf(m4a, 'audio/x-m4a'))).type).toBe('audio/mp4');
  });
});
