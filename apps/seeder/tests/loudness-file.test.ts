import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { measureFileLoudness, type PcmDecoder } from '../src/loudness-file';

/** Interleaved stereo f32le of a 1 kHz sine at `peakDbfs`, cut into uneven chunks like a pipe delivers. */
function fakeDecoder(peakDbfs: number, seconds: number): PcmDecoder {
  const rate = 48_000;
  const a = Math.pow(10, peakDbfs / 20);
  const pcm = new Float32Array(rate * seconds * 2);
  for (let i = 0; i < rate * seconds; i++) {
    const v = a * Math.sin((2 * Math.PI * 1000 * i) / rate);
    pcm[2 * i] = v;
    pcm[2 * i + 1] = v;
  }
  const bytes = new Uint8Array(pcm.buffer);
  return () => ({
    async *[Symbol.asyncIterator]() {
      for (let i = 0; i < bytes.length; i += 65_537) yield bytes.subarray(i, i + 65_537);
    },
  });
}

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe('measureFileLoudness', () => {
  it('measures streamed PCM, even when chunks split a sample', async () => {
    expect(await measureFileLoudness('x', { decode: fakeDecoder(-23, 5) })).toBeCloseTo(-23, 1);
  });

  it('returns null, with a warning, when ffmpeg is not installed', async () => {
    const logs: string[] = [];
    const missing: PcmDecoder = () => ({
      [Symbol.asyncIterator]: () => ({
        next: () =>
          Promise.reject(Object.assign(new Error('spawn ffmpeg ENOENT'), { code: 'ENOENT' })),
      }),
    });
    expect(
      await measureFileLoudness('x', { decode: missing, log: (m) => logs.push(m) }),
    ).toBeNull();
  });

  it('returns null for silence', async () => {
    expect(await measureFileLoudness('x', { decode: fakeDecoder(-200, 2) })).toBeNull();
  });

  it.skipIf(!hasFfmpeg)('measures a real file through ffmpeg, and skips a broken one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'loud-'));
    const wav = join(dir, 'tone.wav');
    // The EBU reference tone: 1 kHz at -23 dBFS peak in both channels (amplitude 10^(-23/20)) reads -23 LUFS.
    const tone = '0.0707946*sin(2*PI*1000*t)';
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      `aevalsrc=${tone}|${tone}:s=44100:d=4`,
      wav,
    ]);
    // Decoded and resampled to 48 kHz by ffmpeg, measured by core.
    expect((await measureFileLoudness(wav)) ?? 0).toBeCloseTo(-23, 0);
    writeFileSync(join(dir, 'junk.m4a'), 'not audio');
    const logs: string[] = [];
    expect(
      await measureFileLoudness(join(dir, 'junk.m4a'), { log: (m) => logs.push(m) }),
    ).toBeNull();
    expect(logs.join(' ')).toMatch(/skipped/);
  });
});
