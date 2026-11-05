'use client';
import { useEffect, useState } from 'react';
import { recommend } from '@swarmplay/core';
import { loadSignals } from '@/lib/taste/signals';

/**
 * What Home has learned, in plain words, so the recommendations are not a black box: the artists it leans towards and
 * how many signals it used. It is computed here from the on-device history and shown only to you.
 */
export function TasteCard() {
  const [view, setView] = useState<{
    top: recommend.ArtistTaste[];
    signals: number;
    hidden: number;
  } | null>(null);
  useEffect(() => {
    void loadSignals(() => undefined).then((signals) => {
      const p = recommend.buildProfile(signals, Date.now());
      setView({ top: recommend.topArtists(p, 5), signals: p.signalCount, hidden: p.hidden.size });
    });
  }, []);
  if (!view) return null;
  return (
    <section className="glass space-y-3 rounded-[22px] p-5" aria-label="What Home has learned">
      <h2 className="text-xl font-bold tracking-tight">What Home has learned</h2>
      {view.top.length === 0 ? (
        <p className="text-muted text-sm">
          Nothing yet. Play a few songs or press the heart, and the artists you lean towards show up
          here.
        </p>
      ) : (
        <ol className="divide-border divide-y text-sm" data-testid="taste-artists">
          {view.top.map((a) => (
            <li key={a.name} className="flex items-center justify-between gap-3 py-2">
              <span className="truncate font-medium">{a.name}</span>
              <span className="text-muted shrink-0 text-xs">
                {a.plays} {a.plays === 1 ? 'play' : 'plays'}
                {a.likes ? ` · ${a.likes} liked` : ''}
              </span>
            </li>
          ))}
        </ol>
      )}
      <p className="text-subtle text-xs">
        Worked out on this device from {view.signals} {view.signals === 1 ? 'signal' : 'signals'}
        {view.hidden ? ` and ${view.hidden} song${view.hidden === 1 ? '' : 's'} you hid` : ''}.
        Older listening counts less. You can reset it in Settings.
      </p>
    </section>
  );
}
