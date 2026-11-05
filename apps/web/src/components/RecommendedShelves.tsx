'use client';
import { useState } from 'react';
import { getPlayer } from '@/lib/player/player-service';
import { logFeedback } from '@/lib/taste/feedback';
import type { HomeSection } from '@/lib/taste/use-recommendations';
import { Shelf, TrackCard } from './Shelf';

/**
 * The personal shelves on Home. Every card says why it is there (a real fact from your history or the swarm), and a
 * song from the public swarm is marked unverified, exactly as it is everywhere else.
 */
export function RecommendedShelves({ sections }: { sections: HomeSection[] }) {
  // "Not interested" removes the card at once; the choice is also remembered so the song is not suggested again
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  return (
    <>
      {sections.map((sec) => {
        const items = sec.items.filter((i) => !dismissed.has(i.item.infohash));
        if (items.length === 0) return null;
        const queue = items.map((i) => i.item);
        return (
          <Shelf key={sec.id} title={sec.title}>
            {items.map(({ item, reason }) => (
              <TrackCard
                key={item.id}
                track={item}
                subtitle={
                  <>
                    {item.artist}
                    {reason || item.origin === 'public' ? (
                      <span className="text-subtle block">
                        {[reason, item.origin === 'public' ? 'unverified' : '']
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    ) : null}
                  </>
                }
                href={item.origin === 'mine' ? undefined : `/track/${item.id}`}
                onPlay={() => void getPlayer()?.play(item, queue)}
                onDismiss={() => {
                  setDismissed((d) => new Set(d).add(item.infohash));
                  void logFeedback({
                    kind: 'hide',
                    at: Date.now(),
                    infohash: item.infohash,
                    artist: item.artist,
                    album: item.album,
                  });
                }}
              />
            ))}
          </Shelf>
        );
      })}
    </>
  );
}
