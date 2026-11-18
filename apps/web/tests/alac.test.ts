import { describe, expect, it } from 'vitest';
import { isAlacM4a, planFor } from '../src/lib/publisher/sniff';

const enc = new TextEncoder();
const u32 = (n: number) =>
  Uint8Array.from([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
const cat = (...p: Uint8Array[]) => Uint8Array.from(p.flatMap((x) => Array.from(x)));
/** ftyp + a minimal stsd whose first entry has the given format. */
const m4a = (format: string) =>
  cat(
    u32(20),
    enc.encode('ftyp'),
    enc.encode('M4A '),
    u32(0),
    u32(32),
    enc.encode('stsd'),
    u32(0),
    u32(1),
    u32(16),
    enc.encode(format),
    new Uint8Array(8),
  );

describe('isAlacM4a', () => {
  it('flags ALAC but not AAC, and survives short or random input', () => {
    expect(isAlacM4a(m4a('alac'))).toBe(true);
    expect(isAlacM4a(m4a('mp4a'))).toBe(false);
    expect(isAlacM4a(new Uint8Array(0))).toBe(false);
    expect(isAlacM4a(enc.encode('stsd'))).toBe(false);
  });
});

describe('planFor: lossless rule', () => {
  const pad = (...head: number[]) => Uint8Array.from([...head, ...new Array(40).fill(0)]);
  const text = (t: string, at = 0) =>
    Uint8Array.from([...new Array(at).fill(0), ...enc.encode(t), ...new Array(40).fill(0)]);

  it('shares playable formats untouched', () => {
    expect(planFor(m4a('mp4a'))).toEqual({ format: 'aac', convert: false });
    expect(planFor(text('ID3'))).toEqual({ format: 'mp3', convert: false });
    expect(planFor(pad(0xff, 0xfb))).toEqual({ format: 'mp3', convert: false });
    expect(planFor(text('fLaC'))).toEqual({ format: 'flac', convert: false });
  });

  it('converts only what browsers cannot all play, and only to flac', () => {
    expect(planFor(m4a('alac'))).toEqual({ format: 'flac', convert: true });
    expect(
      planFor(cat(enc.encode('RIFF'), u32(0), enc.encode('WAVEfmt '), new Uint8Array(8))),
    ).toEqual({
      format: 'flac',
      convert: true,
    });
    expect(planFor(text('OggS'))).toEqual({ format: 'flac', convert: true });
    expect(planFor(pad(0x1a, 0x45, 0xdf, 0xa3))).toEqual({ format: 'flac', convert: true });
  });

  it('refuses anything else', () => {
    expect(planFor(enc.encode('<html>not audio at all</html>'))).toBeNull();
    expect(planFor(new Uint8Array(0))).toBeNull();
  });
});
