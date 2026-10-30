'use client';
import { useNotices } from '@/lib/presence/network-store';

export function Toasts() {
  const { notices, dismiss } = useNotices();
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed top-3 right-3 z-50 flex max-w-sm flex-col gap-2"
    >
      {notices.map((n) => (
        <div
          key={n.id}
          className="card pointer-events-auto flex items-start gap-3 text-sm shadow-lg"
        >
          <span
            className={
              n.kind === 'error' ? 'text-bad' : n.kind === 'success' ? 'text-good' : 'text-accent'
            }
          >
            ●
          </span>
          <p className="flex-1">{n.text}</p>
          <button
            className="text-muted hover:text-fg"
            onClick={() => dismiss(n.id)}
            aria-label="Dismiss"
          >
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
