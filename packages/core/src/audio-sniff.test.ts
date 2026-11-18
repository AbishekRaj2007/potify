import { describe, expect, it } from 'vitest';
import { sniffAudioMime } from './audio-format';

const bytes = (...parts: (string | number[])[]): Uint8Array =>
  new Uint8Array(
    parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p)),
  );

describe('sniffAudioMime', () => {
  it('recognises each stored format from its first bytes', () => {
    expect(sniffAudioMime(bytes('fLaC', [0, 0, 0, 0x22]))).toBe('audio/flac');
    expect(sniffAudioMime(bytes('OggS', [0, 2]))).toBe('audio/ogg');
    expect(sniffAudioMime(bytes([0, 0, 0, 0x20], 'ftypM4A '))).toBe('audio/mp4');
    expect(sniffAudioMime(bytes('ID3', [3, 0]))).toBe('audio/mpeg');
    expect(sniffAudioMime(bytes([0xff, 0xfb, 0x90, 0]))).toBe('audio/mpeg');
  });
  it('returns null for anything else, including empty input', () => {
    expect(sniffAudioMime(new Uint8Array(0))).toBeNull();
    expect(sniffAudioMime(bytes('not audio at all'))).toBeNull();
    expect(sniffAudioMime(bytes([0xff, 0x10]))).toBeNull();
  });
});
