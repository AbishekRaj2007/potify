'use client';
import { useEffect, useRef, useState } from 'react';
import {
  SLEEP_PRESETS_MIN,
  formatRemaining,
  remainingMs,
  sleepAfter,
  sleepAtEndOfTrack,
  sleepOff,
  type SleepTimer,
} from '@swarmplay/core';
import { getPlayer } from '@/lib/player/player-service';
import { usePlayer } from '@/lib/player/store';
import { MoonIcon } from './icons';

const same = (a: SleepTimer, b: SleepTimer) =>
  a.kind === b.kind && (a.kind !== 'after' || (b.kind === 'after' && a.minutes === b.minutes));

/** Re-render once a second while a timed timer runs, so the countdown moves. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [active]);
  return now;
}

/** Moon button with a small menu: stop playback after N minutes, at the end of the song, or never. */
export function SleepTimerButton({
  className = 'icon-btn',
  iconClass = 'h-4 w-4',
  menuUp = false,
}: {
  className?: string;
  iconClass?: string;
  /** Open the menu above the button (the phone player bar sits at the bottom of the screen). */
  menuUp?: boolean;
}) {
  const sleep = usePlayer((s) => s.sleep);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const now = useNow(sleep.kind === 'after');
  const left = remainingMs(sleep, now);
  const status =
    sleep.kind === 'after' && left !== null
      ? `Sleep timer: ${formatRemaining(left)} left`
      : sleep.kind === 'end-of-track'
        ? 'Sleep timer: end of this song'
        : 'Sleep timer';

  // Close on outside click or Escape.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (root.current && e.target instanceof Node && !root.current.contains(e.target))
        setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const choose = (t: SleepTimer) => {
    getPlayer()?.setSleepTimer(t);
    setOpen(false);
  };
  // `pnpm dev` only: a 1-minute choice so the fade and pause can be tried by hand without waiting 15 minutes.
  const presets: readonly number[] =
    process.env.NODE_ENV === 'development' ? [1, ...SLEEP_PRESETS_MIN] : SLEEP_PRESETS_MIN;
  const options: { label: string; make: () => SleepTimer; value: SleepTimer }[] = [
    ...presets.map((m) => ({
      label: m === 1 ? '1 minute (dev only)' : `${m} minutes`,
      make: () => sleepAfter(m, Date.now()),
      value: { kind: 'after', minutes: m, endsAt: 0 } as SleepTimer,
    })),
    { label: 'End of this song', make: sleepAtEndOfTrack, value: sleepAtEndOfTrack() },
    { label: 'Off', make: sleepOff, value: sleepOff() },
  ];

  return (
    <div ref={root} className="relative flex items-center">
      <button
        className={`${className} ${sleep.kind !== 'off' ? '!text-accent !opacity-100' : ''}`}
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={status}
        title={status}
      >
        <MoonIcon className={iconClass} />
      </button>
      {left !== null ? (
        <span className="text-accent ml-0.5 text-[10px] font-semibold tabular-nums">
          {formatRemaining(left)}
        </span>
      ) : null}
      {open ? (
        <div
          role="menu"
          aria-label="Sleep timer"
          className={`glass-strong absolute right-0 z-30 w-48 rounded-2xl p-1.5 ${menuUp ? 'bottom-full mb-2' : 'top-full mt-2'}`}
        >
          <p className="text-muted px-3 pt-1 pb-1.5 text-xs font-semibold">Stop playing after</p>
          {options.map((o) => {
            const checked = same(sleep, o.value);
            return (
              <button
                key={o.label}
                role="menuitemradio"
                aria-checked={checked}
                className={`hover:bg-surface-2 flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-sm ${checked ? 'text-accent font-semibold' : ''}`}
                onClick={() => choose(o.make())}
              >
                {o.label}
                {checked ? <span aria-hidden>✓</span> : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
