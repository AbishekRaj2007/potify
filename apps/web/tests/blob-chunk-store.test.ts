import { describe, expect, it } from 'vitest';
import { blobChunkStoreFor } from '@/lib/p2p/blob-chunk-store';

describe('blobChunkStoreFor (Spike C: serve pieces straight from a cached file)', () => {
  const data = Uint8Array.from({ length: 10 }, (_, i) => i);
  const Store = blobChunkStoreFor(new Blob([data]));
  const read = (
    s: InstanceType<typeof Store>,
    i: number,
    o?: { offset?: number; length?: number },
  ) =>
    new Promise<Uint8Array>((res, rej) =>
      s.get(i, o ?? {}, (e, v) => (e ? rej(e) : res(v as Uint8Array))),
    );

  it('reads whole pieces, the short last piece, and sub-ranges', async () => {
    const s = new Store(4);
    expect(Array.from(await read(s, 0))).toEqual([0, 1, 2, 3]);
    expect(Array.from(await read(s, 2))).toEqual([8, 9]);
    expect(Array.from(await read(s, 1, { offset: 1, length: 2 }))).toEqual([5, 6]);
  });
  it('errors out of range and treats writes as no-ops (the bytes are already verified + immutable)', async () => {
    const s = new Store(4);
    await expect(read(s, 5)).rejects.toThrow(/not found/i);
    await new Promise<void>((res, rej) =>
      s.put(0, Uint8Array.from([7, 7, 7, 7]), (e) => (e ? rej(e) : res())),
    );
    expect(Array.from(await read(s, 0))).toEqual([0, 1, 2, 3]);
  });
});
