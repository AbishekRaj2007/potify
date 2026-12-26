import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  queue as q,
  sleepAtEndOfTrack,
  sleepOff,
  type CatalogTrack,
  type FetchHandle,
  type Settings,
} from '@swarmplay/core';

// The settings store reads IndexedDB in the app; here it is a plain object the tests change.
let settings: Settings = { ...DEFAULT_SETTINGS };
vi.mock('../src/lib/p2p/settings-store', () => ({
  useSettings: { getState: () => ({ settings }) },
}));
const fetchMock = vi.fn<(t: CatalogTrack, o: { signal: AbortSignal }) => Promise<FetchHandle>>();
vi.mock('../src/lib/p2p/services', () => ({
  getServices: async () => ({ fetcher: { fetch: fetchMock } }),
}));
vi.mock('../src/lib/music/local-library', () => ({
  isLocalId: () => false,
  resolveLocalFile: async () => null,
}));

const { Transitions } = await import('../src/lib/player/transitions');
const { DeckSet } = await import('../src/lib/player/deck-set');
const { usePlayer } = await import('../src/lib/player/store');
type NowPlaying = import('../src/lib/player/now-playing').NowPlaying;

/** Enough of an <audio> element for decks, preroll and the fader. */
class FakeEl extends EventTarget {
  error: { code: number } | null = null;
  volume = 1;
  muted = false;
  preload = '';
  src = '';
  currentTime = 0;
  duration = 200;
  paused = false;
  ended = false;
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

const track = (id: string) =>
  ({ id, title: id, infohash: `hash-${id}` }) as unknown as CatalogTrack;
const handle = (src: string): FetchHandle => ({
  src,
  transport: 'swarm',
  markFirstAudio: () => undefined,
  markRequested: () => undefined,
  done: new Promise<never>(() => undefined),
  cancel: () => undefined,
});

function setup() {
  const els = [new FakeEl(), new FakeEl()];
  const decks = new DeckSet(els as unknown as HTMLAudioElement[]);
  const now = {
    track: track('a'),
    prefetchAbort: new AbortController(),
    release: vi.fn(),
  } as unknown as NowPlaying & { release: ReturnType<typeof vi.fn> };
  let current: NowPlaying | null = now;
  const host = {
    decks,
    detachNow: vi.fn(() => {
      const n = current;
      current = null;
      return n;
    }),
    advance: vi.fn(),
    refreshProtection: vi.fn(),
  };
  usePlayer.setState({
    tracks: { a: track('a'), b: track('b') },
    queue: q.setQueue(q.emptyQueue(), ['a', 'b'], 0),
  });
  const [active, idle] = els as [FakeEl, FakeEl];
  return { t: new Transitions(host), host, now, active, idle, decks };
}

beforeEach(() => {
  settings = { ...DEFAULT_SETTINGS, gapless: true, crossfadeS: 0 };
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (t) => handle(`blob:${t.id}`));
});

describe('Transitions: preroll', () => {
  it('loads the next song on the idle element in the last 15 s, once', async () => {
    const { t, active, idle } = setup();
    active.currentTime = 100;
    t.tick();
    expect(fetchMock).not.toHaveBeenCalled(); // too early
    active.currentTime = 190;
    t.tick();
    t.tick();
    await vi.waitFor(() => expect(idle.src).toBe('blob:b'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(t.preroll.trackId).toBe('b');
  });

  it('loads nothing when the sleep timer stops at the end of this song', async () => {
    const { t, active } = setup();
    usePlayer.setState({ sleep: sleepAtEndOfTrack() });
    try {
      active.currentTime = 190;
      t.tick();
      settings = { ...settings, crossfadeS: 6 };
      active.currentTime = 196;
      t.tick();
      await Promise.resolve();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(t.preroll.trackId).toBeNull();
    } finally {
      usePlayer.setState({ sleep: sleepOff() });
    }
  });

  it('with data saver on, waits for the last 5 s', async () => {
    vi.stubGlobal('navigator', { connection: { saveData: true } });
    try {
      const { t, active, idle } = setup();
      active.currentTime = 190; // 10 s left: too early when saving data
      t.tick();
      expect(t.preroll.trackId).toBeNull();
      active.currentTime = 196;
      t.tick();
      await vi.waitFor(() => expect(idle.src).toBe('blob:b'));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does nothing when gapless and crossfade are off, or the song is paused', () => {
    settings = { ...settings, gapless: false };
    const a = setup();
    a.active.currentTime = 190;
    a.t.tick();
    settings = { ...settings, gapless: true };
    const b = setup();
    b.active.currentTime = 190;
    b.active.paused = true;
    b.t.tick();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a failed preroll is not retried on every tick, but is tried again for the next song', async () => {
    fetchMock.mockRejectedValue(new Error('no peers'));
    const { t, active } = setup();
    active.currentTime = 190;
    t.tick();
    await vi.waitFor(() => expect(t.preroll.trackId).toBeNull());
    t.tick();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    t.newSong();
    t.tick();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });
});

describe('Transitions: crossfade', () => {
  beforeEach(() => {
    settings = { ...settings, crossfadeS: 6 };
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it('hands the playing song to the fader and moves the player to the other element', () => {
    const { t, host, now, active, idle, decks } = setup();
    active.currentTime = 195; // 5 s left of a 6 s fade
    t.tick();
    expect(host.detachNow).toHaveBeenCalledTimes(1);
    expect(host.advance).toHaveBeenCalledTimes(1);
    expect(decks.active.el).toBe(idle);
    expect(t.tailHash).toBe('hash-a'); // the fading song stays protected from eviction
    expect(now.prefetchAbort.signal.aborted).toBe(true);
    expect(now.release).not.toHaveBeenCalled(); // still audible
  });

  it('releases the old song once it has faded out', () => {
    const { t, host, now, active } = setup();
    active.currentTime = 195;
    t.tick();
    active.currentTime = 200;
    active.ended = true;
    vi.advanceTimersByTime(100);
    expect(now.release).toHaveBeenCalledTimes(1);
    expect(t.tailHash).toBeNull();
    expect(host.refreshProtection).toHaveBeenCalled();
  });

  it('the listener taking over ends the fade at once', () => {
    const { t, now, active, idle } = setup();
    active.currentTime = 195;
    t.tick();
    t.interrupt();
    expect(now.release).toHaveBeenCalledTimes(1);
    expect(active.paused).toBe(true);
    expect(idle.volume).toBeGreaterThan(0); // the new song plays at full level
  });

  it('starts only one fade while one is running', () => {
    const { t, host, active } = setup();
    active.currentTime = 195;
    t.tick();
    t.tick();
    expect(host.detachNow).toHaveBeenCalledTimes(1);
    expect(host.advance).toHaveBeenCalledTimes(1);
  });
});
