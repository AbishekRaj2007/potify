'use client';
import { useNotices } from '@/lib/presence/network-store';
import { CloseIcon } from './icons';

const TONE = {
  info: 'bg-[#2e77d0] text-white',
  success: 'bg-[#1ed760] text-black',
  error: 'bg-[#e91429] text-white',
} as const;

/** Short messages, as a coloured banner above the player bar (like the original's snackbar). */
export function Toasts() {
  const { notices, dismiss } = useNotices();
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-28 z-50 flex flex-col items-center gap-2 px-4"
    >
      {notices.map((n) => (
        <div
          key={n.id}
          className={`pointer-events-auto flex max-w-xl items-center gap-4 rounded-md px-4 py-3 text-sm font-medium shadow-xl ${TONE[n.kind]}`}
        >
          <p className="flex-1">{n.text}</p>
          <button
            className="opacity-70 hover:opacity-100"
            onClick={() => dismiss(n.id)}
            aria-label="Dismiss"
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>
      ))}
    </div>
  );
}
