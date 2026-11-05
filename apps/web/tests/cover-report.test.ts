import { beforeEach, describe, expect, it } from 'vitest';
import { useCoverReport } from '@/lib/music/cover-report';

describe('cover report tally', () => {
  beforeEach(() => useCoverReport.getState().reset());

  it('counts each reason separately', () => {
    const r = useCoverReport.getState();
    r.record('found');
    r.record('found');
    r.record('no-picture');
    r.record('unsupported-format');
    r.record('unreadable-picture');
    const s = useCoverReport.getState();
    expect([s.found, s.noPicture, s.unsupported, s.unreadable]).toEqual([2, 1, 1, 1]);
  });

  it('reset clears the tally', () => {
    useCoverReport.getState().record('found');
    useCoverReport.getState().reset();
    expect(useCoverReport.getState().found).toBe(0);
  });
});
