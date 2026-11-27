'use client';
import Link from 'next/link';
import { useShallow } from 'zustand/react/shallow';
import { getPlayer } from '@/lib/player/player-service';
import { currentTrack, usePlayer } from '@/lib/player/store';
import { Cover } from './Cover';
import { HeartButton } from './HeartButton';
import { SleepTimerButton } from './SleepTimerButton';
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

const fmt = (s: number) => {
  if (!Number.isFinite(s) || s < 0) return '0:00';
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
};

const TRANSPORT_LABEL = {
  cache: 'from your device',
  rtc: 'from a nearby peer',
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

  const playBtn = (
    <button
      className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-fg text-canvas transition active:scale-95 hover:opacity-90 disabled:opacity-40"
      disabled={idle}
      onClick={() => player?.toggle()}
      aria-label={playing ? 'Pause' : 'Play'}
      title="Play/pause (space)"
    >
      {s.status === 'loading' ? (
        <span className="border-canvas/30 border-t-canvas h-4 w-4 animate-spin rounded-full border-2" />
      ) : playing ? (
        <PauseIcon className="h-5 w-5" />
      ) : (
        <PlayIcon className="h-5 w-5" />
      )}
    </button>
  );

  return (
    <section
      aria-label="Now playing"
      className="glass-strong z-20 mx-3 mb-2 shrink-0 rounded-[26px] px-3 py-2 md:order-first md:mt-3 md:mb-0 md:px-4"
    >
      <div className="flex items-center gap-2 md:gap-4">
        {/* transport: Apple Music keeps it at the left of the toolbar */}
        <div className="order-2 flex shrink-0 items-center gap-1 md:order-1">
          <button
            className="icon-btn hidden md:grid"
            disabled={idle}
            onClick={() => player?.toggleShuffle()}
            aria-pressed={s.shuffle}
            aria-label="Shuffle (s)"
            title="Shuffle (s)"
          >
            <ShuffleIcon className="h-4 w-4" />
          </button>
          <button
            className="icon-btn hidden md:grid"
            disabled={idle}
            onClick={() => player?.prev()}
            aria-label="Previous (Shift+←)"
            title="Previous (Shift+←)"
          >
            <SkipBackIcon className="h-5 w-5" />
          </button>
          {playBtn}
          <button
            className="icon-btn"
            disabled={idle}
            onClick={() => player?.next()}
            aria-label="Next (Shift+→)"
            title="Next (Shift+→)"
          >
            <SkipForwardIcon className="h-5 w-5" />
          </button>
          {/* Narrow screens hide the right-hand group, so the sleep timer sits here instead. */}
          <div className="md:hidden">
            <SleepTimerButton menuUp />
          </div>
          <button
            className="icon-btn hidden md:grid"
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

        {/* middle: the "now playing" capsule: artwork, title, artist and the scrubber */}
        <div className="bg-surface order-1 flex min-w-0 flex-1 items-center gap-3 rounded-2xl px-2 py-1.5 md:order-2 md:mx-auto md:max-w-[640px]">
          {track ? (
            <Cover seed={track.sha256} size={44} className="!rounded-lg" />
          ) : (
            <div className="bg-surface-2 grid h-11 w-11 shrink-0 place-items-center rounded-[22px]">
              <span className="text-subtle text-lg">♪</span>
            </div>
          )}
          <div className="min-w-0 flex-1">
            {track ? (
              <>
                <Link
                  href={`/track/${track.id}`}
                  className="block truncate text-center text-sm font-semibold hover:underline"
                >
                  {track.title}
                </Link>
                <p className="text-muted truncate text-center text-xs">
                  {s.status === 'loading' ? 'Finding the fastest source…' : track.artist}
                  {s.transport && s.status !== 'loading'
                    ? ` · ${TRANSPORT_LABEL[s.transport]}`
                    : ''}
                </p>
              </>
            ) : (
              <p className="text-subtle text-center text-sm">Pick a song to start listening</p>
            )}
            <div className="mt-1 flex items-center gap-2">
              <span className="text-muted w-9 text-right text-[10px] tabular-nums">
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
              <span className="text-muted w-9 text-[10px] tabular-nums">{fmt(dur)}</span>
            </div>
          </div>
        </div>

        {/* right: queue + volume */}
        <div className="order-3 hidden shrink-0 items-center justify-end gap-1 md:flex">
          {track ? <HeartButton track={track} className="icon-btn" /> : null}
          <SleepTimerButton />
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
            className="sp-range hidden w-[90px] lg:block"
            style={{ ['--val' as string]: pct(s.muted ? 0 : s.volume, 1) }}
          />
        </div>
      </div>
      {s.error ? (
        <p role="alert" className="text-bad px-1 pt-1 text-center text-xs">
          {s.error}
        </p>
      ) : null}
    </section>
  );
}
