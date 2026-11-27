import { afterEach, describe, expect, it, vi } from 'vitest';

// `publicEnv` is read once when the module loads, so each case sets the variable and loads a fresh copy.
async function stunUrlsWith(value: string | undefined): Promise<string[]> {
  vi.resetModules();
  if (value === undefined) vi.stubEnv('NEXT_PUBLIC_STUN_URLS', undefined);
  else vi.stubEnv('NEXT_PUBLIC_STUN_URLS', value);
  const { publicEnv } = await import('@/lib/env');
  return publicEnv.stunUrls;
}

describe('NEXT_PUBLIC_STUN_URLS', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('uses the public STUN servers when unset (what real users get)', async () => {
    expect(await stunUrlsWith(undefined)).toEqual([
      'stun:stun.l.google.com:19302',
      'stun:global.stun.twilio.com:3478',
    ]);
  });

  it('uses no STUN server when set but empty (the E2E run)', async () => {
    expect(await stunUrlsWith('')).toEqual([]);
  });

  it('reads a comma-separated list, ignoring spaces and blanks', async () => {
    expect(await stunUrlsWith(' stun:a.example:3478 , ,stun:b.example ')).toEqual([
      'stun:a.example:3478',
      'stun:b.example',
    ]);
  });
});
