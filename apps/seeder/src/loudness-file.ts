import { spawn } from 'node:child_process';
import { catalogLoudness, deinterleave, LoudnessMeter } from '@swarmplay/core';

/**
 * Measure a song file's loudness on the publisher's machine. ffmpeg decodes it to 48 kHz stereo float PCM on stdout
 * and core's streaming LoudnessMeter does the BS.1770 math as the bytes arrive, so a long FLAC never sits in memory.
 *
 * ffmpeg is optional: without it the measurement is simply skipped (null) and the song plays as loud as it is, as
 * before. It is a tool already on most publishers' machines (`brew install ffmpeg`), not a new npm dependency.
 */

const RATE = 48_000;
const CHANNELS = 2;

/** Yields raw f32le stereo PCM chunks for `path`. Rejects with code 'ENOENT' if the decoder is not installed. */
export type PcmDecoder = (path: string, signal?: AbortSignal) => AsyncIterable<Uint8Array>;

export const ffmpegDecoder =
  (bin = process.env.FFMPEG_PATH || 'ffmpeg'): PcmDecoder =>
  (path, signal) => ({
    async *[Symbol.asyncIterator]() {
      const p = spawn(
        bin,
        [
          '-v',
          'error',
          '-nostdin',
          '-i',
          path,
          '-f',
          'f32le',
          '-ac',
          String(CHANNELS),
          '-ar',
          String(RATE),
          '-',
        ],
        { stdio: ['ignore', 'pipe', 'pipe'], signal },
      );
      let stderr = '';
      p.stderr.on('data', (d: Buffer) => {
        if (stderr.length < 2000) stderr += d.toString();
      });
      const exited = new Promise<number | null>((resolve, reject) => {
        p.once('error', reject);
        p.once('close', resolve);
      });
      exited.catch(() => undefined); // surfaced below
      for await (const chunk of p.stdout) yield new Uint8Array(chunk as Buffer);
      const code = await exited;
      if (code !== 0)
        throw new Error(`ffmpeg could not decode the file: ${stderr.trim().slice(0, 200)}`);
    },
  });

let warned = false;

/**
 * Integrated loudness of the file in LUFS, rounded for the catalog, or null when it cannot be measured (no ffmpeg,
 * a file ffmpeg cannot read, silence). Never throws: a missing loudness only means the song is not turned down.
 */
export async function measureFileLoudness(
  path: string,
  opts: { decode?: PcmDecoder; signal?: AbortSignal; log?: (msg: string) => void } = {},
): Promise<number | null> {
  const decode = opts.decode ?? ffmpegDecoder();
  const log = opts.log ?? ((m: string) => console.warn(m));
  const meter = new LoudnessMeter(RATE, CHANNELS);
  let rest: Uint8Array = new Uint8Array(0);
  try {
    for await (const chunk of decode(path, opts.signal)) {
      const bytes = rest.length ? concat(rest, chunk) : chunk;
      const r = deinterleave(bytes, CHANNELS);
      meter.push(r.channels);
      rest = r.rest;
    }
  } catch (e) {
    if ((e as { code?: string }).code === 'ENOENT') {
      if (!warned)
        log('loudness: ffmpeg not found, so songs are not measured (they play unchanged).');
      warned = true;
    } else log(`loudness: skipped ${path}: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
  return catalogLoudness(meter.value());
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}
