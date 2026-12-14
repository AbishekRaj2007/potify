/**
 * Integrated loudness of a song (ITU-R BS.1770-4 / EBU R128), in LUFS. The publisher measures it once, it is signed
 * into the catalog with the rest of the entry, and players turn loud songs down so one song does not blast after a
 * quiet one. Pure math on decoded samples, so the web publisher (WebAudio) and the seeder (ffmpeg) share it.
 *
 * The steps, as the standard defines them:
 *  1. K-weighting: a high-shelf ("head") filter then a high-pass, approximating how loud we hear each frequency.
 *  2. Mean square over 400 ms blocks overlapping by 75%, summed over channels (left and right weigh 1 each).
 *  3. Gating: drop blocks quieter than -70 LUFS (silence), then drop blocks more than 10 LU below the average of what
 *     is left (quiet passages), and average the rest.
 */

export const ABSOLUTE_GATE_LUFS = -70;
const RELATIVE_GATE_LU = 10;

/** The quietest and loudest values a catalog entry may carry (anything else is a broken measurement). */
export const MIN_LOUDNESS_LUFS = -70;
export const MAX_LOUDNESS_LUFS = 0;

export interface Biquad {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/**
 * The two K-weighting stages for any sample rate, derived from their analog prototypes as the reference
 * implementations do (the standard lists coefficients for 48 kHz only; these reproduce them at 48 kHz).
 */
export function kWeighting(sampleRate: number): [Biquad, Biquad] {
  // Stage 1: high shelf, about +4 dB above ~1.7 kHz.
  const f0 = 1681.974450955533;
  const gainDb = 3.999843853973347;
  const q = 0.7071752369554196;
  const k = Math.tan((Math.PI * f0) / sampleRate);
  const vh = Math.pow(10, gainDb / 20);
  const vb = Math.pow(vh, 0.4996667741545416);
  const a0 = 1 + k / q + k * k;
  const shelf: Biquad = {
    b0: (vh + (vb * k) / q + k * k) / a0,
    b1: (2 * (k * k - vh)) / a0,
    b2: (vh - (vb * k) / q + k * k) / a0,
    a1: (2 * (k * k - 1)) / a0,
    a2: (1 - k / q + k * k) / a0,
  };
  // Stage 2: high-pass at ~38 Hz (the "RLB" curve).
  const f1 = 38.13547087602444;
  const q1 = 0.5003270373238773;
  const k1 = Math.tan((Math.PI * f1) / sampleRate);
  const a01 = 1 + k1 / q1 + k1 * k1;
  const highpass: Biquad = {
    b0: 1,
    b1: -2,
    b2: 1,
    a1: (2 * (k1 * k1 - 1)) / a01,
    a2: (1 - k1 / q1 + k1 * k1) / a01,
  };
  return [shelf, highpass];
}

const toLufs = (meanSquare: number) => -0.691 + 10 * Math.log10(meanSquare);

/** Filter memory of one channel (direct form I, both stages). */
interface ChannelState {
  x1: number;
  x2: number;
  y1: number;
  y2: number;
  z1: number;
  z2: number;
}
const freshState = (): ChannelState => ({ x1: 0, x2: 0, y1: 0, y2: 0, z1: 0, z2: 0 });

/**
 * Streaming meter: feed decoded audio in chunks of any size with `push`, then read `value()`. Memory stays small
 * (one number per 100 ms), so a whole song never has to be held as samples, which matters when ffmpeg streams it.
 *
 * K-weighted energy is summed into 100 ms segments; four consecutive segments make one 400 ms block, which gives the
 * standard's 75% overlap. Only the first two channels are used: songs are mono or stereo (surround channels would
 * need their own weights).
 */
export class LoudnessMeter {
  private readonly filters: [Biquad, Biquad];
  private readonly step: number;
  private readonly states: ChannelState[];
  /** Energy of completed segments, summed over channels. */
  private readonly segments: number[] = [];
  /** Energy of the segment being filled, and how many samples (per channel) it has. */
  private partial = 0;
  private filled = 0;

  constructor(
    readonly sampleRate: number,
    channels: number,
  ) {
    this.filters = kWeighting(sampleRate);
    this.step = Math.max(1, Math.round(sampleRate / 10));
    this.states = Array.from({ length: Math.min(2, Math.max(1, channels)) }, freshState);
  }

  /** Add the next samples. All channel arrays must have the same length (extra channels are ignored). */
  push(channels: readonly Float32Array[]): void {
    const used = channels.slice(0, this.states.length);
    const n = Math.min(...used.map((c) => c.length));
    if (!Number.isFinite(n)) return;
    const [f, g] = this.filters;
    let i = 0;
    while (i < n) {
      const take = Math.min(n - i, this.step - this.filled);
      for (let c = 0; c < used.length; c++) {
        const x = used[c];
        const st = this.states[c];
        if (!x || !st) continue;
        let { x1, x2, y1, y2, z1, z2 } = st;
        let energy = 0;
        for (let k = i; k < i + take; k++) {
          const xi = x[k] ?? 0;
          const y = f.b0 * xi + f.b1 * x1 + f.b2 * x2 - f.a1 * y1 - f.a2 * y2;
          x2 = x1;
          x1 = xi;
          const z = g.b0 * y + g.b1 * y1 + g.b2 * y2 - g.a1 * z1 - g.a2 * z2;
          y2 = y1;
          y1 = y;
          z2 = z1;
          z1 = z;
          energy += z * z;
        }
        Object.assign(st, { x1, x2, y1, y2, z1, z2 });
        this.partial += energy;
      }
      this.filled += take;
      i += take;
      if (this.filled === this.step) {
        this.segments.push(this.partial);
        this.partial = 0;
        this.filled = 0;
      }
    }
  }

  /** Integrated loudness so far, or null if under one 400 ms block or entirely below the silence gate. */
  value(): number | null {
    const seg = this.segments;
    const blocks: number[] = [];
    for (let i = 0; i + 4 <= seg.length; i++) {
      const p =
        ((seg[i] ?? 0) + (seg[i + 1] ?? 0) + (seg[i + 2] ?? 0) + (seg[i + 3] ?? 0)) /
        (4 * this.step);
      if (p > 0 && toLufs(p) > ABSOLUTE_GATE_LUFS) blocks.push(p);
    }
    if (blocks.length === 0) return null;
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    const relativeGate = toLufs(mean(blocks)) - RELATIVE_GATE_LU;
    const kept = blocks.filter((p) => toLufs(p) > relativeGate);
    return toLufs(mean(kept.length ? kept : blocks));
  }
}

/**
 * Integrated loudness of decoded audio held in memory. `channels` are the left/right (or mono) sample arrays in
 * [-1, 1]. Returns null for audio shorter than one 400 ms block, or entirely below the -70 LUFS silence gate.
 */
export function integratedLoudness(
  channels: readonly Float32Array[],
  sampleRate: number,
): number | null {
  if (!(sampleRate > 0) || channels.length === 0) return null;
  const meter = new LoudnessMeter(sampleRate, channels.length);
  meter.push(channels);
  return meter.value();
}

/**
 * Split interleaved 32-bit float PCM (what `ffmpeg -f f32le` writes) into channel arrays. A trailing partial frame
 * is returned as `rest` so a streaming caller can prepend it to the next chunk.
 */
export function deinterleave(
  bytes: Uint8Array,
  channels: number,
): { channels: Float32Array[]; rest: Uint8Array } {
  const frameBytes = 4 * channels;
  const frames = Math.floor(bytes.length / frameBytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, frames * frameBytes);
  const out = Array.from({ length: channels }, () => new Float32Array(frames));
  for (let f = 0; f < frames; f++)
    for (let c = 0; c < channels; c++) {
      const arr = out[c];
      if (arr) arr[f] = view.getFloat32((f * channels + c) * 4, true);
    }
  return { channels: out, rest: bytes.slice(frames * frameBytes) };
}

/** Loudness as a catalog stores it: rounded to 0.1 LU and clamped to the allowed range, or null if unknown. */
export function catalogLoudness(lufs: number | null): number | null {
  if (lufs === null || !Number.isFinite(lufs)) return null;
  return Math.round(Math.min(MAX_LOUDNESS_LUFS, Math.max(MIN_LOUDNESS_LUFS, lufs)) * 10) / 10;
}

/** What players aim for. -16 LUFS is a common target for music on phones and laptops. */
export const TARGET_LOUDNESS_LUFS = -16;

/**
 * The volume factor (0..1) that brings a song to the target. Loud songs are turned DOWN; quiet ones are left alone,
 * never boosted: boosting needs Web Audio (an audio element's volume stops at 1), and Web Audio cannot read
 * cross-origin web seeds that do not send CORS headers. A song with no measurement plays at 1 (as before).
 */
export function loudnessFactor(
  lufs: number | null | undefined,
  target: number = TARGET_LOUDNESS_LUFS,
): number {
  if (lufs === null || lufs === undefined || !Number.isFinite(lufs)) return 1;
  const gainDb = target - lufs;
  return Math.min(1, Math.pow(10, gainDb / 20));
}
