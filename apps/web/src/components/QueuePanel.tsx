'use client';
import { queue as q } from '@swarmplay/core';
import { getPlayer } from '@/lib/player/player-service';
import { usePlayer } from '@/lib/player/store';
import { Cover } from './Cover';
import { CloseIcon } from './icons';

/** The queue as a right-hand panel (a bottom sheet on phones): what is playing, then what comes next. */
export function QueuePanel() {
  const open = usePlayer((s) => s.queueOpen);
  const queue = usePlayer((s) => s.queue);
  const tracks = usePlayer((s) => s.tracks);
  const player = getPlayer();
  if (!open) return null;

  const rows = queue.order
    .map((idx, pos) => ({ pos, t: tracks[queue.ids[idx] ?? ''] }))
    .filter((r) => r.t);
  const now = rows.find((r) => r.pos === queue.pos);
  const next = rows.filter((r) => r.pos !== queue.pos);

  const Row = ({
    pos,
    t,
    current,
  }: {
    pos: number;
    t: NonNullable<(typeof rows)[number]['t']>;
    current?: boolean;
  }) => (
    <li className="group flex items-center gap-1 rounded-md px-2 py-1.5 hover:bg-white/10">
      <button
        className="flex min-w-0 flex-1 items-center gap-3 text-left"
        onClick={() => player?.jumpTo(pos)}
      >
        <Cover seed={t.sha256} size={44} className="!rounded" />
        <span className="min-w-0">
          <span
            className={`block truncate text-sm font-medium ${current ? 'text-accent' : 'text-white'}`}
          >
            {t.title}
          </span>
          <span className="text-muted block truncate text-xs">{t.artist}</span>
        </span>
      </button>
      <button
        className="text-muted p-2 opacity-0 transition group-focus-within:opacity-100 group-hover:opacity-100 hover:text-white"
        onClick={() => player?.removeFromQueue(pos)}
        aria-label={`Remove ${t.title} from queue`}
      >
        <CloseIcon className="h-4 w-4" />
      </button>
    </li>
  );

  return (
    <aside
      aria-label="Queue"
      className="bg-bg fixed inset-x-2 bottom-24 z-40 flex max-h-[60dvh] flex-col rounded-lg shadow-2xl shadow-black md:static md:inset-auto md:max-h-none md:w-[320px] md:shrink-0 md:shadow-none lg:w-[360px]"
    >
      <header className="flex items-center justify-between px-4 pt-4 pb-2">
        <h2 className="text-base font-bold">Queue</h2>
        <button
          className="icon-btn"
          aria-label="Close queue"
          onClick={() => usePlayer.setState({ queueOpen: false })}
        >
          <CloseIcon className="h-4 w-4" />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {rows.length === 0 ? (
          <p className="text-muted px-2 py-6 text-sm">
            The queue is empty. Play a song or press + on one.
          </p>
        ) : null}
        {now ? (
          <>
            <h3 className="text-muted px-2 pt-2 pb-1 text-sm font-bold">Now playing</h3>
            <ul>
              <Row pos={now.pos} t={now.t as NonNullable<typeof now.t>} current />
            </ul>
          </>
        ) : null}
        {next.length > 0 ? (
          <>
            <h3 className="text-muted px-2 pt-4 pb-1 text-sm font-bold">Next up</h3>
            <ul>
              {next.map((r) => (
                <Row key={`${r.pos}`} pos={r.pos} t={r.t as NonNullable<typeof r.t>} />
              ))}
            </ul>
          </>
        ) : null}
        <p className="text-subtle px-2 pt-3 text-xs">
          Position {q.currentId(queue) ? queue.pos + 1 : 0} of {queue.order.length}
        </p>
      </div>
    </aside>
  );
}
