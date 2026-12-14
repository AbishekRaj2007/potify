import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CrossfadeController } from '../src/lib/player/crossfade-controller';
import { OutputLevel } from '../src/lib/player/output-level';

/** Just enough of an <audio> element for a fade: position, duration, volume and pause/src handling. */
class FakeEl {
  volume = 1;
  currentTime = 0;
  duration = 200;
  paused = false;
  ended = false;
  src = 'x';
  pause() {
    this.paused = true;
  }
  removeAttribute() {
    this.src = '';
  }
  load() {}
}

const deck = () => {
  const el = new FakeEl();
  const level = new OutputLevel(el);
  return { el, asDeck: { el: el as unknown as HTMLAudioElement, level } };
};

describe('CrossfadeController', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('fades the old song out and the new one in, then releases the old one', () => {
    const out = deck();
    const inc = deck();
    out.el.currentTime = 194; // 6 s left
    const release = vi.fn();
    const x = new CrossfadeController();
    x.start({ ...out.asDeck, release }, inc.asDeck, 6);
    expect(inc.el.volume).toBe(0); // silent until it really plays
    expect(out.el.volume).toBe(1);

    out.el.currentTime = 197; // halfway
    inc.el.currentTime = 3;
    vi.advanceTimersByTime(60);
    expect(out.el.volume).toBeCloseTo(Math.SQRT1_2, 2);
    expect(inc.el.volume).toBeCloseTo(Math.SQRT1_2, 2);

    out.el.currentTime = 200;
    out.el.ended = true;
    inc.el.currentTime = 6;
    vi.advanceTimersByTime(60);
    expect(release).toHaveBeenCalledOnce();
    expect(out.el.paused).toBe(true);
    expect(out.el.src).toBe('');
    expect(inc.el.volume).toBe(1);
    expect(x.running).toBe(false);
  });

  it('stop() ends it at once: old silent and released, new at full level', () => {
    const out = deck();
    const inc = deck();
    out.el.currentTime = 196;
    const release = vi.fn();
    const x = new CrossfadeController();
    x.start({ ...out.asDeck, release }, inc.asDeck, 6);
    x.stop();
    expect(release).toHaveBeenCalledOnce();
    expect(inc.el.volume).toBe(1);
    expect(x.running).toBe(false);
  });

  it('gives up on a fade that stalls', () => {
    const out = deck();
    const inc = deck();
    out.el.currentTime = 196;
    const release = vi.fn();
    const x = new CrossfadeController();
    x.start({ ...out.asDeck, release }, inc.asDeck, 6);
    vi.advanceTimersByTime(30_000); // nothing moved: a frozen stream
    expect(release).toHaveBeenCalledOnce();
    expect(inc.el.volume).toBe(1);
  });
});
