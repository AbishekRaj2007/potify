import { describe, expect, it } from 'vitest';
import { isAlacM4a } from '../src/lib/publisher/sniff';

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
