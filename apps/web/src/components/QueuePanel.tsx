'use client';
import { queue as q } from '@swarmplay/core';
import { getPlayer } from '@/lib/player/player-service';
import { usePlayer } from '@/lib/player/store';
import { Cover } from './Cover';

export function QueuePanel({ open }: { open: boolean }) {
  const queue = usePlayer((s) => s.queue);
  const tracks = usePlayer((s) => s.tracks);
  const player = getPlayer();
  if (!open) return null;
  return (
    <aside
      aria-label="Queue"
      className="card fixed right-3 bottom-28 z-40 max-h-[60dvh] w-[min(24rem,calc(100vw-1.5rem))] overflow-y-auto shadow-xl"
    >
      <h2 className="mb-2 text-sm font-semibold">Up next</h2>
      {queue.order.length === 0 ? <p className="text-muted text-sm">The queue is empty.</p> : null}
      <ol className="space-y-1">
        {queue.order.map((idx, pos) => {
          const t = tracks[queue.ids[idx] ?? ''];
          if (!t) return null;
          const current = pos === queue.pos;
          return (
            <li
              key={`${idx}-${pos}`}
              className={`flex items-center gap-2 rounded-md p-1 ${current ? 'bg-surface-2' : ''}`}
            >
              <button
                className="flex min-w-0 flex-1 items-center gap-2 text-left"
                onClick={() => player?.jumpTo(pos)}
              >
                <Cover seed={t.sha256} size={32} />
                <span className="min-w-0">
                  <span className={`block truncate text-sm ${current ? 'text-accent' : ''}`}>
                    {t.title}
                  </span>
                  <span className="text-muted block truncate text-xs">{t.artist}</span>
                </span>
              </button>
              <button
                className="text-muted hover:text-fg px-2"
                onClick={() => player?.removeFromQueue(pos)}
                aria-label={`Remove ${t.title} from queue`}
              >
                ×
              </button>
            </li>
          );
        })}
      </ol>
      <p className="text-muted mt-2 text-xs">
        Position {q.currentId(queue) ? queue.pos + 1 : 0} of {queue.order.length}
      </p>
    </aside>
  );
}
