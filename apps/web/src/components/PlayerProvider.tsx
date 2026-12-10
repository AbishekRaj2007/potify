'use client';
import { useEffect, useRef, type ReactNode } from 'react';
import { PlayerService, getPlayer, setPlayer } from '@/lib/player/player-service';
import { usePlayer } from '@/lib/player/store';
import { CatalogBootstrap } from './CatalogBootstrap';

/**
 * Owns the <audio> elements and the PlayerService. Mounted once in the root layout. There are two elements so a
 * crossfade can play the next song under the current one; only one plays at any other time.
 */
export function PlayerProvider({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLAudioElement>(null);
  const ref2 = useRef<HTMLAudioElement>(null);

  useEffect(() => {
    const audio = ref.current;
    const audio2 = ref2.current;
    if (!audio || !audio2) return;
    const svc = new PlayerService(audio, audio2);
    setPlayer(svc);

    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (
        t &&
        (t.tagName === 'INPUT' ||
          t.tagName === 'TEXTAREA' ||
          t.tagName === 'SELECT' ||
          t.isContentEditable)
      )
        return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const p = getPlayer();
      if (!p) return;
      switch (e.key) {
        case ' ':
        case 'k':
          e.preventDefault();
          p.toggle();
          break;
        case 'ArrowRight':
          e.preventDefault();
          if (e.shiftKey) p.next();
          else p.seekBy(5);
          break;
        case 'ArrowLeft':
          e.preventDefault();
          if (e.shiftKey) p.prev();
          else p.seekBy(-5);
          break;
        case 'ArrowUp':
          e.preventDefault();
          p.setVolume(usePlayer.getState().volume + 0.05);
          break;
        case 'ArrowDown':
          e.preventDefault();
          p.setVolume(usePlayer.getState().volume - 0.05);
          break;
        case 'm':
          p.toggleMute();
          break;
        case 's':
          p.toggleShuffle();
          break;
        case 'r':
          p.cycleRepeat();
          break;
        case '/':
          e.preventDefault();
          document.getElementById('search-input')?.focus();
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      svc.dispose();
      setPlayer(null);
    };
  }, []);

  return (
    <>
      {/* Music only: there is no spoken content to caption. */}
      <audio ref={ref} hidden />
      <audio ref={ref2} hidden />
      <CatalogBootstrap />
      {children}
    </>
  );
}
