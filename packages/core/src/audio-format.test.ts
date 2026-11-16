import { describe, expect, it } from 'vitest';
import { formatExt, formatMime, isAudioFormat } from './audio-format';

describe('audio formats', () => {
  it('maps each format to the extension and MIME type browsers expect', () => {
    expect([formatExt('flac'), formatMime('flac')]).toEqual(['flac', 'audio/flac']);
    expect([formatExt('mp3'), formatMime('mp3')]).toEqual(['mp3', 'audio/mpeg']);
    expect([formatExt('aac'), formatMime('aac')]).toEqual(['m4a', 'audio/mp4']);
  });
  it('recognises only known formats, including names inherited from Object', () => {
    expect(isAudioFormat('flac')).toBe(true);
    for (const v of ['wav', 'toString', '__proto__', 5, null]) expect(isAudioFormat(v)).toBe(false);
  });
});
