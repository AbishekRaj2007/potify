'use client';
import { useShallow } from 'zustand/react/shallow';
import { getPlayer } from '@/lib/player/player-service';
import { currentTrack, usePlayer } from '@/lib/player/store';
import { Cover } from './Cover';
import { QueuePanel } from './QueuePanel';

const fmt = (s: number) => {
  if (!Number.isFinite(s) || s < 0) return '0:00';
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
};

const TRANSPORT_LABEL = {
  cache: 'from your device',
  swarm: 'from the swarm',
  http: 'from the web seed',
} as const;

export function NowPlayingBar() {
  const track = usePlayer(currentTrack);
  const s = usePlayer(
    useShallow((p) => ({
      status: p.status,
      currentTime: p.currentTime,
      duration: p.duration,
      volume: p.volume,
      muted: p.muted,
      shuffle: p.queue.shuffle,
      repeat: p.queue.repeat,
      error: p.error,
      transport: p.transport,
      queueOpen: p.queueOpen,
    })),
  );
  const player = getPlayer();
  if (!track) return null;
  const playing = s.status === 'playing';

  return (
    <>
      <QueuePanel open={s.queueOpen} />
      <section
        aria-label="Now playing"
        className="border-border bg-surface/95 fixed inset-x-0 bottom-0 z-40 border-t backdrop-blur"
      >
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2">
          <div className="flex min-w-0 flex-1 basis-48 items-center gap-3">
            <Cover seed={track.sha256} size={44} />
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{track.title}</p>
              <p className="text-muted truncate text-xs">
                {s.status === 'loading' ? 'Finding the fastest source…' : track.artist}
                {s.transport && s.status !== 'loading' ? ` · ${TRANSPORT_LABEL[s.transport]}` : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1">
            <button
              className={`btn ${s.shuffle ? 'text-accent' : ''}`}
              onClick={() => player?.toggleShuffle()}
              aria-pressed={s.shuffle}
              aria-label="Shuffle (s)"
              title="Shuffle (s)"
            >
              ⇄
            </button>
            <button
              className="btn"
              onClick={() => player?.prev()}
              aria-label="Previous (Shift+←)"
              title="Previous (Shift+←)"
            >
              ⏮
            </button>
            <button
              className="btn btn-primary min-w-14"
              onClick={() => player?.toggle()}
              aria-label={playing ? 'Pause' : 'Play'}
              title="Play/pause (space)"
            >
              {s.status === 'loading' ? '…' : playing ? '⏸' : '▶'}
            </button>
            <button
              className="btn"
              onClick={() => player?.next()}
              aria-label="Next (Shift+→)"
              title="Next (Shift+→)"
            >
              ⏭
            </button>
            <button
              className={`btn ${s.repeat !== 'off' ? 'text-accent' : ''}`}
              onClick={() => player?.cycleRepeat()}
              aria-label={`Repeat: ${s.repeat} (r)`}
              title={`Repeat: ${s.repeat} (r)`}
            >
              {s.repeat === 'one' ? '🔂' : '🔁'}
            </button>
          </div>

          <div className="order-last flex w-full items-center gap-2 md:order-none md:w-auto md:flex-1">
            <span className="text-muted w-10 text-right text-xs tabular-nums">
              {fmt(s.currentTime)}
            </span>
            <input
              type="range"
              min={0}
              max={Math.max(1, s.duration)}
              step={0.5}
              value={Math.min(s.currentTime, s.duration || 0)}
              onChange={(e) => player?.seek(Number(e.target.value))}
              aria-label="Seek"
              className="accent-accent h-1 flex-1"
            />
            <span className="text-muted w-10 text-xs tabular-nums">{fmt(s.duration)}</span>
          </div>

          <div className="flex items-center gap-2">
            <button
              className="btn"
              onClick={() => player?.toggleMute()}
              aria-label={s.muted ? 'Unmute (m)' : 'Mute (m)'}
            >
              {s.muted || s.volume === 0 ? '🔇' : '🔊'}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={s.muted ? 0 : s.volume}
              onChange={(e) => player?.setVolume(Number(e.target.value))}
              aria-label="Volume"
              className="accent-accent hidden h-1 w-20 sm:block"
            />
            <button
              className="btn"
              aria-expanded={s.queueOpen}
              onClick={() => usePlayer.setState({ queueOpen: !s.queueOpen })}
            >
              Queue
            </button>
          </div>
        </div>
        {s.error ? (
          <p role="alert" className="text-bad px-4 pb-2 text-center text-xs">
            {s.error}
          </p>
        ) : null}
      </section>
    </>
  );
}
