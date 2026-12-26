import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, MIN_CACHE_BYTES, effectiveCap, parseSettings } from './settings';

describe('settings', () => {
  it('falls back to defaults for junk and clamps the minimum cap', () => {
    expect(parseSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings({ maxCacheBytes: 5 }).maxCacheBytes).toBe(MIN_CACHE_BYTES);
    expect(parseSettings({ helpNetwork: 'yes', evictionPolicy: 'weird' })).toMatchObject({
      helpNetwork: true,
      evictionPolicy: 'scored',
    });
  });
  it('keeps a boolean predictive-prefetch choice and defaults it on', () => {
    expect(parseSettings({}).predictivePrefetch).toBe(true);
    expect(parseSettings({ predictivePrefetch: false }).predictivePrefetch).toBe(false);
    expect(parseSettings({ predictivePrefetch: 'no' }).predictivePrefetch).toBe(true);
  });

  it('keeps crossfade off by default and within 0..12 whole seconds', () => {
    expect(parseSettings({}).gapless).toBe(true);
    expect(parseSettings({ gapless: false }).gapless).toBe(false);
    expect(parseSettings({ gapless: 'yes' }).gapless).toBe(true);
    expect(parseSettings({}).crossfadeS).toBe(0);
    expect(parseSettings({ crossfadeS: 5.7 }).crossfadeS).toBe(5);
    expect(parseSettings({ crossfadeS: 99 }).crossfadeS).toBe(12);
    expect(parseSettings({ crossfadeS: -3 }).crossfadeS).toBe(0);
    expect(parseSettings({ crossfadeS: 'long' }).crossfadeS).toBe(0);
  });

  it('keeps a boolean even-out-volume choice and defaults it on', () => {
    expect(parseSettings({}).normalizeVolume).toBe(true);
    expect(parseSettings({ normalizeVolume: false }).normalizeVolume).toBe(false);
    expect(parseSettings({ normalizeVolume: 1 }).normalizeVolume).toBe(true);
  });

  it('donated pool never exceeds the total cap', () => {
    const s = parseSettings({ maxCacheBytes: 200 * 1024 * 1024, donateBytes: 10 ** 12 });
    expect(s.donateBytes).toBe(s.maxCacheBytes);
  });
  it('effective cap = min(user cap, 0.5 * quota)', () => {
    expect(effectiveCap(500, 600)).toBe(300);
    expect(effectiveCap(500, 5000)).toBe(500);
    expect(effectiveCap(500, null)).toBe(500);
  });
});
