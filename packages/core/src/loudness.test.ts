import { describe, expect, it } from 'vitest';
import {
  catalogLoudness,
  deinterleave,
  LoudnessMeter,
  integratedLoudness,
  kWeighting,
  loudnessFactor,
  TARGET_LOUDNESS_LUFS,
} from './loudness';

/** A sine at `peakDbfs` (peak level), `seconds` long. */
function sine(freq: number, peakDbfs: number, seconds: number, rate: number): Float32Array {
  const a = Math.pow(10, peakDbfs / 20);
  const out = new Float32Array(Math.round(seconds * rate));
  for (let i = 0; i < out.length; i++) out[i] = a * Math.sin((2 * Math.PI * freq * i) / rate);
  return out;
}
const concat = (...xs: Float32Array[]) => {
  const out = new Float32Array(xs.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of xs) {
    out.set(x, o);
    o += x.length;
  }
  return out;
};

describe('kWeighting', () => {
  it('matches the coefficients the standard lists for 48 kHz', () => {
    const [shelf, hp] = kWeighting(48_000);
    expect(shelf.b0).toBeCloseTo(1.53512485958697, 8);
    expect(shelf.b1).toBeCloseTo(-2.69169618940638, 8);
    expect(shelf.b2).toBeCloseTo(1.19839281085285, 8);
    expect(shelf.a1).toBeCloseTo(-1.69065929318241, 8);
    expect(shelf.a2).toBeCloseTo(0.73248077421585, 8);
    expect(hp.a1).toBeCloseTo(-1.99004745483398, 8);
    expect(hp.a2).toBeCloseTo(0.99007225036621, 8);
  });
});

describe('integratedLoudness', () => {
  it('reads -23 LUFS for the EBU reference tone (stereo 1 kHz sine at -23 dBFS), at 48 and 44.1 kHz', () => {
    for (const rate of [48_000, 44_100]) {
      const s = sine(1000, -23, 10, rate);
      expect(integratedLoudness([s, s], rate)).toBeCloseTo(-23, 1);
    }
  });

  it('reads one channel 3 dB quieter than the same tone in both', () => {
    const s = sine(1000, -23, 5, 48_000);
    expect(integratedLoudness([s], 48_000)).toBeCloseTo(-26, 1);
  });

  it('ignores silence (absolute gate) and quiet passages (relative gate)', () => {
    const rate = 48_000;
    const loud = sine(1000, -20, 10, rate);
    const alone = integratedLoudness([loud, loud], rate) ?? 0;
    const withSilence = concat(loud, new Float32Array(10 * rate));
    // Within 0.2 LU: the blocks straddling the edge are partly tone and still count, as the standard says.
    expect(
      Math.abs((integratedLoudness([withSilence, withSilence], rate) ?? 0) - alone),
    ).toBeLessThan(0.2);
    // A passage 30 dB quieter is below the relative gate, so it does not pull the result down.
    const withQuiet = concat(loud, sine(1000, -50, 10, rate));
    expect(Math.abs((integratedLoudness([withQuiet, withQuiet], rate) ?? 0) - alone)).toBeLessThan(
      0.2,
    );
  });

  it('knows nothing about silence, tiny clips or bad input', () => {
    expect(integratedLoudness([new Float32Array(48_000 * 2)], 48_000)).toBeNull();
    expect(integratedLoudness([sine(1000, -20, 0.2, 48_000)], 48_000)).toBeNull();
    expect(integratedLoudness([], 48_000)).toBeNull();
    expect(integratedLoudness([sine(1000, -20, 1, 48_000)], 0)).toBeNull();
  });

  it('weights a deep bass tone below a mid tone of the same level (K-weighting)', () => {
    const rate = 48_000;
    const bass = sine(30, -20, 5, rate);
    const mid = sine(1000, -20, 5, rate);
    expect(integratedLoudness([bass], rate) ?? 0).toBeLessThan(
      (integratedLoudness([mid], rate) ?? 0) - 1,
    );
  });
});

describe('LoudnessMeter (streaming)', () => {
  it('gives the same answer fed in odd-sized chunks as all at once', () => {
    const rate = 44_100;
    const s = concat(sine(440, -14, 3, rate), sine(3000, -24, 2, rate));
    const whole = integratedLoudness([s, s], rate);
    const m = new LoudnessMeter(rate, 2);
    for (let i = 0; i < s.length; i += 7919)
      m.push([s.subarray(i, i + 7919), s.subarray(i, i + 7919)]);
    expect(m.value()).toBeCloseTo(whole ?? 0, 9);
  });

  it('reads interleaved float PCM, keeping a partial frame for the next chunk', () => {
    const f = new Float32Array([0.5, -0.5, 0.25, -0.25]);
    const bytes = new Uint8Array(f.buffer);
    const r = deinterleave(bytes.subarray(0, 14), 2); // one full frame + 6 bytes
    expect(Array.from(r.channels[0] ?? [])).toEqual([0.5]);
    expect(Array.from(r.channels[1] ?? [])).toEqual([-0.5]);
    expect(r.rest).toHaveLength(6);
  });
});

describe('catalogLoudness and loudnessFactor', () => {
  it('rounds to 0.1 and clamps to the allowed range', () => {
    expect(catalogLoudness(-14.26)).toBe(-14.3);
    expect(catalogLoudness(3)).toBe(0);
    expect(catalogLoudness(-90)).toBe(-70);
    expect(catalogLoudness(null)).toBeNull();
    expect(catalogLoudness(Number.NaN)).toBeNull();
  });

  it('turns loud songs down to the target and never boosts quiet ones', () => {
    expect(loudnessFactor(TARGET_LOUDNESS_LUFS + 6)).toBeCloseTo(0.501, 3);
    expect(loudnessFactor(TARGET_LOUDNESS_LUFS)).toBe(1);
    expect(loudnessFactor(-30)).toBe(1);
    expect(loudnessFactor(undefined)).toBe(1);
    expect(loudnessFactor(null)).toBe(1);
  });
});
