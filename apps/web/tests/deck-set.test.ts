import { describe, expect, it, vi } from 'vitest';
import { DeckSet, unload } from '../src/lib/player/deck-set';

/** Enough of an <audio> element for the deck set: events, attributes, volume and src handling. */
class FakeEl extends EventTarget {
  volume = 1;
  muted = false;
  preload = '';
  src = 'x';
  paused = false;
  readonly attrs = new Set<string>();
  toggleAttribute(name: string, on: boolean) {
    if (on) this.attrs.add(name);
    else this.attrs.delete(name);
    return on;
  }
  removeAttribute() {
    this.src = '';
  }
  pause() {
    this.paused = true;
  }
  load = vi.fn();
}
const els = (n: number) => Array.from({ length: n }, () => new FakeEl());
const asAudio = (e: FakeEl[]) => e as unknown as HTMLAudioElement[];

describe('DeckSet', () => {
  it('starts on the first element, marks it active and preloads both', () => {
    const [a, b] = els(2) as [FakeEl, FakeEl];
    const d = new DeckSet(asAudio([a, b]));
    expect(d.active.el).toBe(a);
    expect(d.idle?.el).toBe(b);
    expect(a.attrs.has('data-active')).toBe(true);
    expect(b.attrs.has('data-active')).toBe(false);
    expect([a.preload, b.preload]).toEqual(['auto', 'auto']);
  });

  it('activate moves the player, and the mark with it', () => {
    const [a, b] = els(2) as [FakeEl, FakeEl];
    const d = new DeckSet(asAudio([a, b]));
    const other = d.idle;
    if (!other) throw new Error('two decks expected');
    d.activate(other);
    expect(d.active.el).toBe(b);
    expect(d.idle?.el).toBe(a);
    expect([a.attrs.has('data-active'), b.attrs.has('data-active')]).toEqual([false, true]);
  });

  it('only the active element speaks for the player', () => {
    const [a, b] = els(2) as [FakeEl, FakeEl];
    const d = new DeckSet(asAudio([a, b]));
    const fn = vi.fn();
    d.onActive('ended', fn, new AbortController().signal);
    b.dispatchEvent(new Event('ended')); // the idle deck: a prerolled or fading song
    expect(fn).not.toHaveBeenCalled();
    a.dispatchEvent(new Event('ended'));
    expect(fn).toHaveBeenCalledTimes(1);
    const other = d.idle;
    if (other) d.activate(other);
    b.dispatchEvent(new Event('ended'));
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('stops listening when the signal aborts', () => {
    const [a] = els(1) as [FakeEl];
    const d = new DeckSet(asAudio([a]));
    const fn = vi.fn();
    const life = new AbortController();
    d.onActive('pause', fn, life.signal);
    life.abort();
    a.dispatchEvent(new Event('pause'));
    expect(fn).not.toHaveBeenCalled();
  });

  it('with one element there is no idle deck, and with none it refuses', () => {
    expect(new DeckSet(asAudio(els(1))).idle).toBeNull();
    expect(() => new DeckSet([])).toThrow();
  });

  it('unload stops the element and drops its song', () => {
    const [a] = els(1) as [FakeEl];
    unload(a as unknown as HTMLAudioElement);
    expect(a.paused).toBe(true);
    expect(a.src).toBe('');
    expect(a.load).toHaveBeenCalled();
  });
});
