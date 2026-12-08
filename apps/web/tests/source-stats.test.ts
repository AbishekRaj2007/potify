import { beforeEach, describe, expect, it } from 'vitest';
import { recordSuccess } from '@swarmplay/core';
import { idbDelete, idbGet, idbPut } from '../src/lib/p2p/idb';
import { cleanStats, loadSourceStats } from '../src/lib/p2p/source-stats';

beforeEach(() => idbDelete('settings', 'sourceStats'));

describe('source stats on this device', () => {
  it('keeps only valid host rows from storage (it is untrusted input)', () => {
    const good = recordSuccess(undefined, 50);
    expect(
      cleanStats({
        'https://a.example': good,
        'https://b.example/path': good, // not an origin
        'javascript:alert(1)': good,
        'https://c.example': { successes: -1, failures: 0, consecutiveFailures: 0 },
        'https://d.example': 'nope',
      }),
    ).toEqual({ 'https://a.example': good });
    expect(cleanStats(null)).toEqual({});
  });

  it('survives a reload: updates are saved in a batch and loaded again', async () => {
    const store = await loadSourceStats();
    store.update('https://a.example', (p) => recordSuccess(p, 120));
    store.update('https://a.example', (p) => recordSuccess(p, 80));
    expect(await idbGet('settings', 'sourceStats')).toBeUndefined(); // batched, not written yet
    await new Promise((r) => setTimeout(r, 2200));
    expect(await idbGet('settings', 'sourceStats')).toMatchObject({
      'https://a.example': { successes: 2 },
    });
    const again = await loadSourceStats();
    expect(again.snapshot()['https://a.example']?.successes).toBe(2);
  });

  it('starts empty when nothing (or garbage) was saved', async () => {
    await idbPut('settings', 'sourceStats', 'garbage');
    expect((await loadSourceStats()).snapshot()).toEqual({});
  });
});
