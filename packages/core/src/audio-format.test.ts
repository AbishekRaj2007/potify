import { describe, expect, it } from 'vitest';
import { formatExt, formatMime, isAudioFormat, mimeForFileName } from './audio-format';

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
  it('finds the MIME type from a torrent file name', () => {
    expect(mimeForFileName('abc.flac')).toBe('audio/flac');
    expect(mimeForFileName('abc.MP3')).toBe('audio/mpeg');
    expect(mimeForFileName('abc.m4a')).toBe('audio/mp4');
    expect(mimeForFileName('no-extension')).toBe('audio/mp4');
  });
});
