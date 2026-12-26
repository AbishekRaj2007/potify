import type { CatalogTrack } from '@swarmplay/core';
import { currentTrack, usePlayer } from '../src/player/player-store';
import { loadSourceHealth } from '../src/player/source-health';
import { useSound } from '../src/state/sound-store';

const song = (n: number, over: Partial<CatalogTrack> = {}): CatalogTrack => ({
  id: `h${n}`,
  title: `Song ${n}`,
  artist: 'Artist',
  durationS: 200,
  infohash: `h${n}`,
  sha256: 'a'.repeat(64),
  sizeBytes: 1000,
  format: 'mp3',
  bitrateKbps: 320,
  license: 'CC0-1.0',
  webSeedUrl: `https://example.org/${n}.mp3`,
  status: 'active',
  ...over,
});

const list = [song(1), song(2), song(3)];
const now = () => currentTrack(usePlayer.getState())?.id;

beforeEach(async () => {
  usePlayer.setState({ queue: [], index: 0, paused: true, position: 0, seekTo: null });
  // Each test starts with no host history (failures recorded by one test would reorder sources in the next).
  await loadSourceHealth({ getItem: async () => null, setItem: async () => undefined });
});

describe('player queue', () => {
  it('turns loud songs down unless "Even out volume" is off, and remembers the choice', async () => {
    const loud = song(9, { loudnessLufs: -8 });
    usePlayer.getState().playFrom([loud], 'h9', () => null);
    expect(usePlayer.getState().queue[0]?.volume).toBeLessThan(1);
    await useSound.getState().setEvenVolume(false);
    usePlayer.getState().playFrom([loud], 'h9', () => null);
    expect(usePlayer.getState().queue[0]?.volume).toBe(1);
    useSound.setState({ evenVolume: true });
    await useSound.getState().load();
    expect(useSound.getState().evenVolume).toBe(false); // read back from the phone's storage
    await useSound.getState().setEvenVolume(true);
  });

  it('starts at the tapped song and plays', () => {
    expect(usePlayer.getState().playFrom(list, 'h2', () => null)).toBe(true);
    expect(now()).toBe('h2');
    expect(usePlayer.getState().paused).toBe(false);
  });

  it('moves to the next song when one ends, and stops after the last', () => {
    usePlayer.getState().playFrom(list, 'h2', () => null);
    usePlayer.getState().onEnd();
    expect(now()).toBe('h3');
    usePlayer.getState().onEnd();
    expect(now()).toBe('h3');
    expect(usePlayer.getState().paused).toBe(true);
  });

  it('previous restarts the song after 3 s, otherwise goes back', () => {
    usePlayer.getState().playFrom(list, 'h2', () => null);
    usePlayer.getState().onProgress(10);
    usePlayer.getState().previous();
    expect(now()).toBe('h2');
    expect(usePlayer.getState().seekTo?.at).toBe(0);
    usePlayer.getState().onProgress(1);
    usePlayer.getState().previous();
    expect(now()).toBe('h1');
  });

  it('skips a song that fails instead of stopping the queue', () => {
    usePlayer.getState().playFrom(list, 'h1', () => null);
    usePlayer.getState().onError('broken');
    expect(now()).toBe('h2');
  });

  it('switches to the next mirror at the same position before giving up on a song', () => {
    const m = song(5, { mirrors: ['https://mirror.example/5.mp3'] });
    usePlayer.getState().playFrom([m, song(6)], 'h5', () => null);
    usePlayer.getState().onProgress(1);
    usePlayer.getState().onProgress(2);
    usePlayer.getState().onError('host down');
    const s = usePlayer.getState();
    expect(now()).toBe('h5');
    expect(currentTrack(s)?.url).toBe('https://mirror.example/5.mp3');
    expect(s.seekTo?.at).toBe(2);
    expect(s.error).toBeNull();
    usePlayer.getState().onError('mirror down too');
    expect(now()).toBe('h6');
  });

  it('starts the next song on a host that has not just failed', () => {
    const a = song(7, { mirrors: ['https://mirror.example/7.mp3'] });
    const b = song(8, { mirrors: ['https://mirror.example/8.mp3'] });
    usePlayer.getState().playFrom([a, b], 'h7', () => null);
    usePlayer.getState().onError('example.org down'); // switches song 7 to its mirror
    usePlayer.getState().playFrom([a, b], 'h8', () => null);
    expect(currentTrack(usePlayer.getState())?.url).toBe('https://mirror.example/8.mp3');
  });

  it('refuses to start when nothing in the list can play', () => {
    expect(usePlayer.getState().playFrom([song(4, { webSeedUrl: null })], 'h4', () => null)).toBe(
      false,
    );
    expect(now()).toBeUndefined();
  });
});

describe('listening record (core rules)', () => {
  const { useTaste } = jest.requireActual(
    '../src/state/taste-store',
  ) as typeof import('../src/state/taste-store');
  beforeEach(() => useTaste.setState({ plays: [], feedback: [], likes: {} }));

  it('counts a play after 30 s of real listening, once', () => {
    usePlayer.getState().playFrom(list, 'h1', () => null);
    for (let t = 0.5; t <= 40; t += 0.5) usePlayer.getState().onProgress(t);
    expect(useTaste.getState().plays.map((p) => p.infohash)).toEqual(['h1']);
  });

  it('a seek is not listening', () => {
    usePlayer.getState().playFrom(list, 'h1', () => null);
    usePlayer.getState().onProgress(0.5);
    usePlayer.getState().onProgress(120); // jumped ahead
    expect(useTaste.getState().plays).toHaveLength(0);
  });

  it('leaving early by choice is a skip; a song that ends is not', () => {
    usePlayer.getState().playFrom(list, 'h1', () => null);
    for (let t = 0.5; t <= 5; t += 0.5) usePlayer.getState().onProgress(t);
    usePlayer.getState().next();
    expect(useTaste.getState().feedback.map((f) => [f.kind, f.infohash])).toEqual([['skip', 'h1']]);
    for (let t = 0.5; t <= 5; t += 0.5) usePlayer.getState().onProgress(t);
    usePlayer.getState().onEnd();
    expect(useTaste.getState().feedback).toHaveLength(1);
  });
});
