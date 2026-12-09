import type { CatalogTrack } from '@swarmplay/core';
import { describe, expect, it } from 'vitest';
import { SourceSwitcher } from '../src/lib/player/source-switch';

/** Just enough of an <audio> element: src, currentTime, play() and one-shot listeners. */
class FakeAudio {
  src = '';
  currentSrc = '';
  currentTime = 0;
  plays = 0;
  private listeners: Array<() => void> = [];
  addEventListener(_ev: string, fn: () => void) {
    this.listeners.push(fn);
  }
  play() {
    this.plays++;
    return Promise.resolve();
  }
  /** The new source loaded its metadata. */
  loaded() {
    const l = this.listeners;
    this.listeners = [];
    l.forEach((f) => f());
  }
}

const track = {
  id: 't',
  webSeedUrl: 'https://a.example/x.m4a',
  mirrors: ['https://b.example/x.m4a', 'https://c.example/x.m4a'],
} as unknown as CatalogTrack;

describe('SourceSwitcher', () => {
  it('moves to the next source and resumes from the same position', () => {
    const audio = new FakeAudio();
    const sw = new SourceSwitcher(audio as unknown as HTMLAudioElement);
    audio.src = track.webSeedUrl as string;
    audio.currentTime = 42;
    expect(sw.trySwitch(track, 'http', () => {})).toBe(true);
    expect(audio.src).toBe('https://b.example/x.m4a');
    audio.currentTime = 0;
    audio.loaded();
    expect(audio.currentTime).toBe(42);
    expect(audio.plays).toBe(1);
  });

  it('never goes back to a source that failed, and gives up when none are left', () => {
    const audio = new FakeAudio();
    const sw = new SourceSwitcher(audio as unknown as HTMLAudioElement);
    audio.src = track.webSeedUrl as string;
    const seen = [];
    while (sw.trySwitch(track, 'http', () => {})) seen.push(audio.src);
    expect(seen).toEqual(['https://b.example/x.m4a', 'https://c.example/x.m4a']);
    sw.reset(); // a new track: every source is allowed again
    audio.src = track.webSeedUrl as string;
    expect(sw.trySwitch(track, 'http', () => {})).toBe(true);
  });

  it('does not switch cache or swarm playback', () => {
    const sw = new SourceSwitcher(new FakeAudio() as unknown as HTMLAudioElement);
    expect(sw.trySwitch(track, 'peers', () => {})).toBe(false);
    expect(sw.trySwitch(track, 'cache', () => {})).toBe(false);
    expect(sw.trySwitch(null, 'http', () => {})).toBe(false);
  });
});
