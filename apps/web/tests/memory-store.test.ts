import { describe, expect, it } from 'vitest';
import { MemoryChunkStore } from '@/lib/p2p/memory-store';

const get = (s: MemoryChunkStore, i: number, o?: { offset?: number; length?: number }) =>
  new Promise<Uint8Array>((res, rej) =>
    s.get(i, o ?? {}, (e, v) => (e ? rej(e) : res(v as Uint8Array))),
  );
const put = (s: MemoryChunkStore, i: number, b: Uint8Array) =>
  new Promise<void>((res, rej) => s.put(i, b, (e) => (e ? rej(e) : res())));

describe('MemoryChunkStore (in-flight swarm data; never touches OPFS)', () => {
  it('stores and returns chunks, including partial reads', async () => {
    const s = new MemoryChunkStore(4, { length: 10 });
    await put(s, 0, Uint8Array.from([1, 2, 3, 4]));
    await put(s, 2, Uint8Array.from([9, 10]));
    expect(Array.from(await get(s, 0))).toEqual([1, 2, 3, 4]);
    expect(Array.from(await get(s, 0, { offset: 1, length: 2 }))).toEqual([2, 3]);
    expect(Array.from(await get(s, 2))).toEqual([9, 10]);
  });
  it('rejects wrong-sized chunks and missing chunks', async () => {
    const s = new MemoryChunkStore(4, { length: 10 });
    await expect(put(s, 0, Uint8Array.from([1, 2]))).rejects.toThrow(/length/i);
    await expect(put(s, 2, Uint8Array.from([1, 2, 3]))).rejects.toThrow(/length/i);
    await expect(get(s, 1)).rejects.toThrow(/not found/i);
  });
  it('copies on put (a later mutation of the caller buffer cannot corrupt a verified piece)', async () => {
    const s = new MemoryChunkStore(2, { length: 2 });
    const buf = Uint8Array.from([5, 6]);
    await put(s, 0, buf);
    buf[0] = 99;
    expect(Array.from(await get(s, 0))).toEqual([5, 6]);
  });
  it('is unusable after close/destroy', async () => {
    const s = new MemoryChunkStore(2, { length: 2 });
    await new Promise<void>((r) => s.destroy(() => r()));
    await expect(put(s, 0, Uint8Array.from([1, 2]))).rejects.toThrow(/closed/i);
  });
});
