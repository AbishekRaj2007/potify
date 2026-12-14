import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CatalogTrack, FetchHandle } from '@swarmplay/core';

// The preroller asks the app's TrackFetcher for the song; here that is a fake we control.
const fetchMock = vi.fn<(t: CatalogTrack, o: { signal: AbortSignal }) => Promise<FetchHandle>>();
vi.mock('../src/lib/p2p/services', () => ({
  getServices: async () => ({ fetcher: { fetch: fetchMock } }),
}));
vi.mock('../src/lib/music/local-library', () => ({
  isLocalId: () => false,
  resolveLocalFile: async () => null,
}));

const { Preroller } = await import('../src/lib/player/preroll');
const { DeckSet } = await import('../src/lib/player/deck-set');

class FakeEl extends EventTarget {
  error: { code: number } | null = null;
  volume = 1;
  preload = '';
  src = '';
  paused = true;
  toggleAttribute() {
    return true;
  }
  removeAttribute() {
    this.src = '';
  }
  pause() {
    this.paused = true;
  }
  load() {}
}

const track = (id: string) => ({ id, title: id }) as unknown as CatalogTrack;
const handle = (src: string) => ({
  src,
  transport: 'swarm' as const,
  markFirstAudio: vi.fn<() => void>(),
  markRequested: vi.fn<() => void>(),
  done: new Promise<never>(() => undefined),
  cancel: vi.fn<() => void>(),
});
const idleDeck = () => {
  const d = new DeckSet([new FakeEl(), new FakeEl()] as unknown as HTMLAudioElement[]);
  const idle = d.idle;
  if (!idle) throw new Error('two decks expected');
  return idle;
};

describe('Preroller', () => {
  beforeEach(() => fetchMock.mockReset());

  it('loads the next song on the idle deck and hands it over once, starting its clock then', async () => {
    const h = handle('blob:next');
    fetchMock.mockResolvedValue(h);
    const deck = idleDeck();
    const p = new Preroller();
    await p.start(track('b'), deck);
    expect(deck.el.src).toBe('blob:next');
    expect(p.trackId).toBe('b');
    expect(p.take('c')).toBeNull(); // the queue moved on to another song
    const got = p.take('b');
    expect(got?.deck).toBe(deck);
    expect(got?.now.handle).toBe(h);
    expect(h.markRequested).toHaveBeenCalledTimes(1);
    expect(p.take('b')).toBeNull();
    expect(h.cancel).not.toHaveBeenCalled(); // it is the player's song now
  });

  it('cancel lets go of the fetch and empties the deck', async () => {
    const h = handle('blob:next');
    fetchMock.mockResolvedValue(h);
    const deck = idleDeck();
    const p = new Preroller();
    await p.start(track('b'), deck);
    p.cancel();
    expect(h.cancel).toHaveBeenCalled();
    expect(deck.el.src).toBe('');
    expect(p.trackId).toBeNull();
  });

  it('a fetch that finishes after a cancel is released and never touches the deck', async () => {
    const h = handle('blob:late');
    let finish: (x: FetchHandle) => void = () => undefined;
    fetchMock.mockReturnValue(new Promise((r) => (finish = r)));
    const deck = idleDeck();
    const p = new Preroller();
    const started = p.start(track('b'), deck);
    await Promise.resolve();
    expect(p.take('b')).toBeNull(); // not ready yet: the player loads it the usual way
    p.cancel();
    finish(h);
    await started;
    expect(h.cancel).toHaveBeenCalled();
    expect(deck.el.src).toBe('');
  });

  it('starting another song replaces the first, and a failed fetch leaves nothing behind', async () => {
    const first = handle('blob:b');
    fetchMock.mockResolvedValueOnce(first);
    const deck = idleDeck();
    const p = new Preroller();
    await p.start(track('b'), deck);
    fetchMock.mockRejectedValueOnce(new Error('no peers, no web seed'));
    await p.start(track('c'), deck);
    expect(first.cancel).toHaveBeenCalled();
    expect(p.trackId).toBeNull();
    expect(p.take('c')).toBeNull();
    expect(deck.el.src).toBe('');
  });

  it('does not hand over an element that failed to decode the song', async () => {
    const h = handle('blob:broken');
    fetchMock.mockResolvedValue(h);
    const deck = idleDeck();
    const p = new Preroller();
    await p.start(track('b'), deck);
    (deck.el as unknown as FakeEl).error = { code: 4 }; // MEDIA_ERR_SRC_NOT_SUPPORTED, while idle
    expect(p.take('b')).toBeNull();
    expect(h.cancel).toHaveBeenCalled();
    expect(deck.el.src).toBe('');
    expect(p.trackId).toBeNull();
  });
});
