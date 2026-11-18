import { describe, expect, it } from 'vitest';
import { withAudioType } from '../src/lib/p2p/typed-blob';

const blobOf = (bytes: number[], type = '') => new Blob([new Uint8Array(bytes)], { type });
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

describe('withAudioType', () => {
  it('types an untyped FLAC (what OPFS returns) so Safari will play it', async () => {
    const fixed = await withAudioType(blobOf([...ascii('fLaC'), 0, 0, 0, 0x22, 1, 2, 3]));
    expect(fixed.type).toBe('audio/flac');
    expect(fixed.size).toBe(11); // same bytes, nothing lost
  });
  it('leaves an already typed blob alone', async () => {
    const b = blobOf(ascii('fLaC'), 'audio/x-custom');
    expect(await withAudioType(b)).toBe(b);
  });
  it('keeps unrecognised bytes as they are', async () => {
    const b = blobOf(ascii('mystery data here'));
    expect((await withAudioType(b)).type).toBe('');
  });
});
