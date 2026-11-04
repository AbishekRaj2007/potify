'use client';
import { useCoverReport } from '@/lib/music/cover-report';

/** One quiet line saying how the covers went, e.g. "Covers: 8 found · 3 files have no picture inside". */
export function CoverReportLine() {
  const { found, noPicture, unsupported, unreadable } = useCoverReport();
  const parts = [
    found ? `${found} found` : null,
    noPicture
      ? `${noPicture} ${noPicture === 1 ? 'file has' : 'files have'} no picture inside`
      : null,
    unsupported ? `${unsupported} in a format whose covers aren't read (Ogg, Opus, WAV)` : null,
    unreadable ? `${unreadable} with a picture that couldn't be used (too large or damaged)` : null,
  ].filter(Boolean);
  if (parts.length === 0) return null;
  return (
    <p className="text-subtle text-xs" data-testid="cover-report">
      Covers: {parts.join(' · ')}
    </p>
  );
}
