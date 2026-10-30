import { describe, expect, it } from 'vitest';
import { startTrack, tick, type PlayCounterState } from './play-counter';

function run(steps: Array<{ t: number; playing?: boolean; seeking?: boolean }>) {
  let s: PlayCounterState = startTrack('x');
  let counted = 0;
  for (const st of steps) {
    const r = tick(s, {
      currentTimeS: st.t,
      playing: st.playing ?? true,
      seeking: st.seeking ?? false,
    });
    s = r.state;
    if (r.justCounted) counted++;
  }
  return { s, counted };
}
const seq = (from: number, to: number, step = 0.25) =>
  Array.from({ length: Math.round((to - from) / step) + 1 }, (_, i) => ({ t: from + i * step }));

describe('play counter', () => {
  it('counts once after ~30 s of continuous audio', () => {
    expect(run(seq(0, 29)).counted).toBe(0);
    expect(run(seq(0, 45)).counted).toBe(1);
  });
  it('paused time does not count', () => {
    expect(run(seq(0, 40).map((x) => ({ ...x, playing: false }))).counted).toBe(0);
  });
  it('seeking forward does not inflate the count', () => {
    const steps = [...seq(0, 10), { t: 100 }, { t: 200 }, { t: 300 }];
    expect(run(steps).counted).toBe(0);
  });
});
