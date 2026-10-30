import { describe, expect, it } from 'vitest';
import { createHttpTransport } from './http-transport';
import type { CatalogTrack } from '../types';

const track = { id: 't', webSeedUrl: 'http://x/a.m4a' } as CatalogTrack;

describe('http transport', () => {
  it('downloads the file and counts bytes as web seed', async () => {
    const body = new Uint8Array([1, 2, 3, 4, 5]);
    const f = (async (_u: string, init?: RequestInit) =>
      init?.method === 'HEAD'
        ? new Response(null, { status: 200 })
        : new Response(body)) as typeof fetch;
    const s = await createHttpTransport(f).open(track, { signal: new AbortController().signal });
    await s.ready;
    expect(s.src).toBe('http://x/a.m4a');
    expect(Array.from(await s.completed)).toEqual([1, 2, 3, 4, 5]);
    expect(s.bytes().webseed).toBe(5);
  });
  it('rejects ready when the origin is missing', async () => {
    const f = (async () => new Response(null, { status: 404 })) as typeof fetch;
    const s = await createHttpTransport(f).open(track, { signal: new AbortController().signal });
    await expect(s.ready).rejects.toThrow(/unavailable/i);
    await s.completed.catch(() => undefined);
  });
  it('refuses a track without a web seed', async () => {
    await expect(
      createHttpTransport().open(
        { ...track, webSeedUrl: null },
        { signal: new AbortController().signal },
      ),
    ).rejects.toThrow();
  });
});
