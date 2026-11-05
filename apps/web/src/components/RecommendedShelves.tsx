'use client';
import { getPlayer } from '@/lib/player/player-service';
import type { HomeSection } from '@/lib/taste/use-recommendations';
import { Shelf, TrackCard } from './Shelf';

/**
 * The personal shelves on Home. Every card says why it is there (a real fact from your history or the swarm), and a
 * song from the public swarm is marked unverified, exactly as it is everywhere else.
 */
export function RecommendedShelves({ sections }: { sections: HomeSection[] }) {
  return (
    <>
      {sections.map((sec) => {
        const queue = sec.items.map((i) => i.item);
        return (
          <Shelf key={sec.id} title={sec.title}>
            {sec.items.map(({ item, reason }) => (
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
              />
            ))}
          </Shelf>
        );
      })}
    </>
  );
}
