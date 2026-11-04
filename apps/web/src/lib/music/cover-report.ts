'use client';
import { create } from 'zustand';
import type { CoverOutcome } from './cover';

/**
 * A tally of what happened to the covers read in this visit, so a plain gradient is explained instead of silent:
 * most often the file simply has no picture inside, or is an Ogg/Opus file (those covers are not read).
 */
interface CoverReport {
  found: number;
  noPicture: number;
  unsupported: number;
  unreadable: number;
  record(reason: CoverOutcome['reason']): void;
  reset(): void;
}

const ZERO = { found: 0, noPicture: 0, unsupported: 0, unreadable: 0 };

export const useCoverReport = create<CoverReport>((set) => ({
  ...ZERO,
  record(reason) {
    set((s) => {
      if (reason === 'found') return { found: s.found + 1 };
      if (reason === 'no-picture') return { noPicture: s.noPicture + 1 };
      if (reason === 'unsupported-format') return { unsupported: s.unsupported + 1 };
      return { unreadable: s.unreadable + 1 };
    });
  },
  reset: () => set(ZERO),
}));
