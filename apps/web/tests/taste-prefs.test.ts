import { beforeEach, describe, expect, it } from 'vitest';
import { logPlay, readPlayLog } from '@/lib/player/play-log';
import { clearFeedback, logFeedback, readFeedback } from '@/lib/taste/feedback';
import { idbAll, idbPut } from '@/lib/p2p/idb';
import { resetTaste, useTastePrefs } from '@/lib/taste/prefs';

describe('taste preferences', () => {
  beforeEach(() => useTastePrefs.setState({ loaded: false, enabled: true }));

  it('is on by default and remembers being turned off across a reload', async () => {
    await useTastePrefs.getState().load();
    expect(useTastePrefs.getState().enabled).toBe(true);
    await useTastePrefs.getState().setEnabled(false);
    useTastePrefs.setState({ loaded: false, enabled: true }); // a fresh page
    await useTastePrefs.getState().load();
    expect(useTastePrefs.getState().enabled).toBe(false);
    await useTastePrefs.getState().setEnabled(true);
  });

  it('reset forgets plays, skips and hides but keeps liked songs', async () => {
    await clearFeedback();
    await logPlay({
      at: 1,
      infohash: 'a'.repeat(40),
      title: 'T',
      sourceMix: { cache: 0, peers: 0, webseed: 0 },
      ttfaMs: null,
      rebuffers: 0,
    });
    await logFeedback({ kind: 'hide', at: 1, infohash: 'b'.repeat(40), artist: 'B' });
    await idbPut('likes', 'c'.repeat(40), { at: 1, track: { infohash: 'c'.repeat(40) } });

    await resetTaste();

    expect(await readPlayLog()).toEqual([]);
    expect(await readFeedback()).toEqual([]);
    expect(await idbAll('likes')).toHaveLength(1);
  });
});
