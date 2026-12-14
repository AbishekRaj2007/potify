import { describe, expect, it } from 'vitest';
import { OutputLevel } from '../src/lib/player/output-level';

describe('OutputLevel', () => {
  it('plays at listener volume x song loudness factor x fade', () => {
    const el = { volume: 1 };
    const o = new OutputLevel(el);
    o.setUser(0.8);
    o.setTrack(0.5);
    expect(el.volume).toBeCloseTo(0.4);
    o.setFade(0.5);
    expect(el.volume).toBeCloseTo(0.2);
    o.setFade(1); // the fade ends: back where the listener left it, nothing to restore
    expect(el.volume).toBeCloseTo(0.4);
  });

  it('keeps every part independent (a new song does not undo the listener volume)', () => {
    const el = { volume: 1 };
    const o = new OutputLevel(el);
    o.setUser(0.3);
    o.setTrack(0.25);
    o.setTrack(1);
    expect(el.volume).toBeCloseTo(0.3);
  });

  it('clamps nonsense to what an element accepts', () => {
    const el = { volume: 1 };
    const o = new OutputLevel(el);
    o.setUser(2);
    o.setTrack(Number.NaN);
    o.setFade(-1);
    expect(el.volume).toBe(0);
    o.setFade(1);
    expect(el.volume).toBe(1);
  });
});
