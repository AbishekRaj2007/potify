import type { CatalogTrack } from '@swarmplay/core';
import { buildQueue, toPlayerTrack } from '../src/player/source';

const song = (n: number, over: Partial<CatalogTrack> = {}): CatalogTrack => ({
  id: `h${n}`,
  title: `Song ${n}`,
  artist: 'Artist',
  durationS: 200,
  infohash: `h${n}`,
  sha256: 'a'.repeat(64),
  sizeBytes: 1000,
  format: 'flac',
  bitrateKbps: 900,
  license: 'CC0-1.0',
  webSeedUrl: `https://example.org/${n}.flac`,
  status: 'active',
  ...over,
});

describe('fetch order on the phone: cache, then web seed', () => {
  it('prefers the saved file, then the https web seed, with the right MIME type', () => {
    expect(toPlayerTrack(song(1), '/data/a.flac')).toMatchObject({
      url: 'file:///data/a.flac',
      from: 'cache',
      contentType: 'audio/flac',
    });
    expect(toPlayerTrack(song(1), null)).toMatchObject({
      url: 'https://example.org/1.flac',
      from: 'http',
    });
  });

  it('turns a loud song down by its signed loudness, and leaves quiet or unmeasured songs alone', () => {
    expect(toPlayerTrack(song(1, { loudnessLufs: -10 }), null)?.volume).toBeCloseTo(0.501, 3);
    expect(toPlayerTrack(song(1, { loudnessLufs: -25 }), null)?.volume).toBe(1);
    expect(toPlayerTrack(song(1), '/data/a.flac')?.volume).toBe(1);
  });

  it('plays every song as it is when "Even out volume" is off', () => {
    const loud = song(1, { loudnessLufs: -10 });
    expect(toPlayerTrack(loud, null, undefined, false)?.volume).toBe(1);
    const { queue } = buildQueue([loud], loud.id, () => null, undefined, false);
    expect(queue[0]?.volume).toBe(1);
  });

  it('cannot play a song with neither, or with a plain-http web seed', () => {
    expect(toPlayerTrack(song(2, { webSeedUrl: null }), null)).toBeNull();
    expect(toPlayerTrack(song(3, { webSeedUrl: 'http://example.org/3.flac' }), null)).toBeNull();
  });

  it('queues only playable songs and starts at the tapped one', () => {
    const list = [song(1), song(2, { webSeedUrl: null }), song(3), song(4)];
    const { queue, startIndex } = buildQueue(list, 'h3', () => null);
    expect(queue.map((q) => q.id)).toEqual(['h1', 'h3', 'h4']);
    expect(startIndex).toBe(1);
  });

  it('a saved song plays even when it has no hosted copy', () => {
    const list = [song(5, { webSeedUrl: null })];
    const { queue } = buildQueue(list, 'h5', () => '/data/5.flac');
    expect(queue[0]?.from).toBe('cache');
  });
});

describe('several hosted sources (mirrors)', () => {
  it('streams the first https source and keeps the rest as alternates, skipping plain http', () => {
    const t = song(9, {
      webSeedUrl: 'http://insecure.example/9.flac',
      mirrors: ['https://m1.example/9.flac', 'https://m2.example/9.flac'],
    });
    expect(toPlayerTrack(t, null)).toMatchObject({
      url: 'https://m1.example/9.flac',
      alternates: ['https://m2.example/9.flac'],
    });
  });
  it('a song hosted only on a mirror is playable', () => {
    const t = song(10, { webSeedUrl: null, mirrors: ['https://m1.example/10.flac'] });
    expect(buildQueue([t], 'h10', () => null).queue).toHaveLength(1);
  });
});
