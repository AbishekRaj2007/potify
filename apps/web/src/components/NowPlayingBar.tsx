'use client';
import Link from 'next/link';
import { useShallow } from 'zustand/react/shallow';
import { getPlayer } from '@/lib/player/player-service';
import { currentTrack, usePlayer } from '@/lib/player/store';
import { Cover } from './Cover';
import {
  MuteIcon,
  PauseIcon,
  PlayIcon,
  QueueIcon,
  RepeatIcon,
  RepeatOneIcon,
  ShuffleIcon,
  SkipBackIcon,
  SkipForwardIcon,
  VolumeIcon,
} from './icons';
import { QueuePanel } from './QueuePanel';

const fmt = (s: number) => {
  if (!Number.isFinite(s) || s < 0) return '0:00';
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
};

const TRANSPORT_LABEL = {
  cache: 'from your device',
  swarm: 'from the swarm',
  http: 'from the web seed',
} as const;
const pct = (v: number, max: number) =>
  `${Math.max(0, Math.min(100, (v / Math.max(max, 0.0001)) * 100))}%`;

/** The player bar: track on the left, transport and progress in the middle, queue and volume on the right. */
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
  const playing = s.status === 'playing';
  const idle = !track;
  const dur = s.duration || track?.durationS || 0;

  return (
    <>
      <QueuePanel open={s.queueOpen} />
      <section aria-label="Now playing" className="bg-canvas shrink-0 px-2 pt-1 pb-2 md:px-4">
        <div className="grid grid-cols-[1fr_auto] items-center gap-x-4 md:h-[72px] md:grid-cols-[minmax(0,30%)_minmax(0,40%)_minmax(0,30%)]">
          {/* left: what is playing */}
          <div className="flex min-w-0 items-center gap-3">
            {track ? (
              <>
                <Cover seed={track.sha256} size={56} className="!rounded" />
                <div className="min-w-0">
                  <Link
                    href={`/track/${track.id}`}
                    className="block truncate text-sm font-medium text-white hover:underline"
                  >
                    {track.title}
                  </Link>
                  <p className="text-muted truncate text-xs">
                    {s.status === 'loading' ? 'Finding the fastest source…' : track.artist}
                    {s.transport && s.status !== 'loading'
                      ? ` · ${TRANSPORT_LABEL[s.transport]}`
                      : ''}
                  </p>
                </div>
              </>
            ) : (
              <p className="text-subtle text-sm">Pick a song to start listening</p>
            )}
          </div>

          {/* middle: transport + progress */}
          <div className="order-last col-span-2 flex flex-col items-center gap-1 md:order-none md:col-span-1">
            <div className="flex items-center gap-3">
              <button
                className="icon-btn"
                disabled={idle}
                onClick={() => player?.toggleShuffle()}
                aria-pressed={s.shuffle}
                aria-label="Shuffle (s)"
                title="Shuffle (s)"
              >
                <ShuffleIcon className="h-4 w-4" />
              </button>
              <button
                className="icon-btn"
                disabled={idle}
                onClick={() => player?.prev()}
                aria-label="Previous (Shift+←)"
                title="Previous (Shift+←)"
              >
                <SkipBackIcon className="h-4 w-4" />
              </button>
              <button
                className="grid h-8 w-8 place-items-center rounded-full bg-white text-black transition hover:scale-105 disabled:opacity-40"
                disabled={idle}
                onClick={() => player?.toggle()}
                aria-label={playing ? 'Pause' : 'Play'}
                title="Play/pause (space)"
              >
                {s.status === 'loading' ? (
                  <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-black/30 border-t-black" />
                ) : playing ? (
                  <PauseIcon className="h-4 w-4" />
                ) : (
                  <PlayIcon className="h-4 w-4" />
                )}
              </button>
              <button
                className="icon-btn"
                disabled={idle}
                onClick={() => player?.next()}
                aria-label="Next (Shift+→)"
                title="Next (Shift+→)"
              >
                <SkipForwardIcon className="h-4 w-4" />
              </button>
              <button
                className="icon-btn"
                disabled={idle}
                onClick={() => player?.cycleRepeat()}
                aria-pressed={s.repeat !== 'off'}
                aria-label={`Repeat: ${s.repeat} (r)`}
                title={`Repeat: ${s.repeat} (r)`}
              >
                {s.repeat === 'one' ? (
                  <RepeatOneIcon className="h-4 w-4" />
                ) : (
                  <RepeatIcon className="h-4 w-4" />
                )}
              </button>
            </div>
            <div className="flex w-full max-w-[560px] items-center gap-2">
              <span className="text-muted w-10 text-right text-[11px] tabular-nums">
                {fmt(s.currentTime)}
              </span>
              <input
                type="range"
                min={0}
                max={Math.max(1, dur)}
                step={0.5}
                value={Math.min(s.currentTime, dur || 0)}
                disabled={idle}
                onChange={(e) => player?.seek(Number(e.target.value))}
                aria-label="Seek"
                className="sp-range"
                style={{ ['--val' as string]: pct(s.currentTime, Math.max(1, dur)) }}
              />
              <span className="text-muted w-10 text-[11px] tabular-nums">{fmt(dur)}</span>
            </div>
          </div>

          {/* right: queue + volume */}
          <div className="flex items-center justify-end gap-1">
            <button
              className="icon-btn"
              aria-expanded={s.queueOpen}
              aria-pressed={s.queueOpen}
              aria-label="Queue"
              title="Queue"
              onClick={() => usePlayer.setState({ queueOpen: !s.queueOpen })}
            >
              <QueueIcon className="h-4 w-4" />
            </button>
            <button
              className="icon-btn"
              onClick={() => player?.toggleMute()}
              aria-label={s.muted ? 'Unmute (m)' : 'Mute (m)'}
            >
              {s.muted || s.volume === 0 ? (
                <MuteIcon className="h-4 w-4" />
              ) : (
                <VolumeIcon className="h-4 w-4" />
              )}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={s.muted ? 0 : s.volume}
              onChange={(e) => player?.setVolume(Number(e.target.value))}
              aria-label="Volume"
              className="sp-range hidden w-[100px] sm:block"
              style={{ ['--val' as string]: pct(s.muted ? 0 : s.volume, 1) }}
            />
          </div>
        </div>
        {s.error ? (
          <p role="alert" className="text-bad px-1 pb-1 text-center text-xs">
            {s.error}
          </p>
        ) : null}
      </section>
    </>
  );
}
