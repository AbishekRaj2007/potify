'use client';
import { useNotices } from '@/lib/presence/network-store';
import { CloseIcon } from './icons';

/** A small coloured dot says what kind of message it is; the message itself sits on glass. */
const TONE = {
  info: 'bg-[#0a84ff]',
  success: 'bg-good',
  error: 'bg-bad',
} as const;

/** Short messages, as a floating glass pill (like a system notification). */
export function Toasts() {
  const { notices, dismiss } = useNotices();
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-36 z-50 flex flex-col items-center gap-2 px-4 md:bottom-8"
    >
      {notices.map((n) => (
        <div
          key={n.id}
          className="glass-strong pointer-events-auto flex max-w-xl items-center gap-3 rounded-full py-2.5 pr-3 pl-4 text-sm font-medium"
        >
          <span aria-hidden className={`h-2.5 w-2.5 shrink-0 rounded-full ${TONE[n.kind]}`} />
          <p className="flex-1">{n.text}</p>
          <button className="icon-btn !h-7 !w-7" onClick={() => dismiss(n.id)} aria-label="Dismiss">
            <CloseIcon className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
