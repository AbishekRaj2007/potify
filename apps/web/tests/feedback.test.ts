import { describe, expect, it } from 'vitest';
import { clearFeedback, logFeedback, readFeedback } from '@/lib/taste/feedback';
import { logPlay, readPlayLog } from '@/lib/player/play-log';

describe('feedback log', () => {
  it('records skips and hides and reads them back, then clears', async () => {
    await clearFeedback();
    await logFeedback({ kind: 'skip', at: 1, infohash: 'a'.repeat(40), artist: 'A' });
    await logFeedback({ kind: 'hide', at: 2, infohash: 'b'.repeat(40), artist: 'B', album: 'X' });
    const rows = await readFeedback();
    expect(rows.map((r) => r.kind)).toEqual(['skip', 'hide']);
    await clearFeedback();
    expect(await readFeedback()).toEqual([]);
  });
});

describe('play log with artist and album', () => {
  it('keeps who made the song, so plays can teach the recommender', async () => {
    await logPlay({
      at: 5,
      infohash: 'c'.repeat(40),
      title: 'T',
      artist: 'Cover Band',
      album: 'First',
      sourceMix: { cache: 0, peers: 0, webseed: 0 },
      ttfaMs: 1,
      rebuffers: 0,
    });
    expect((await readPlayLog()).at(-1)).toMatchObject({ artist: 'Cover Band', album: 'First' });
  });
});
