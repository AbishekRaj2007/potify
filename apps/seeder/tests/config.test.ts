import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';

describe('seeder config: STUN_URLS', () => {
  it('keeps WebTorrent defaults when unset (production)', () => {
    expect(loadConfig({}).stunUrls).toBeUndefined();
  });

  it('means no STUN server when set but empty (E2E: every peer is on one machine)', () => {
    expect(loadConfig({ STUN_URLS: '' }).stunUrls).toEqual([]);
  });

  it('reads a comma-separated list', () => {
    expect(loadConfig({ STUN_URLS: 'stun:a.example:3478, stun:b.example' }).stunUrls).toEqual([
      'stun:a.example:3478',
      'stun:b.example',
    ]);
  });
});
