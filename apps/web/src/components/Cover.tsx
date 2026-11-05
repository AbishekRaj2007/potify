'use client';
import { useCover } from '@/lib/music/covers';

/**
 * Cover art. The song's own embedded picture (a small thumbnail kept on this device) when there is one; otherwise a
 * gradient derived from the file hash (no image requests, no copyright issues). The gradient is also the background, so
 * there is no blank flash while the picture is read from storage.
 */
export function Cover({
  seed,
  size = 44,
  className = '',
}: {
  seed: string;
  size?: number;
  className?: string;
}) {
  const picture = useCover(seed);
  const h1 = parseInt(seed.slice(0, 4) || '0', 16) % 360;
  const h2 = (h1 + 40 + (parseInt(seed.slice(4, 6) || '0', 16) % 80)) % 360;
  return (
    <div
      aria-hidden
      className={`relative shrink-0 overflow-hidden rounded-[10px] ${className}`}
      style={{
        width: size,
        height: size,
        background: `linear-gradient(135deg, hsl(${h1} 70% 60%), hsl(${h2} 75% 42%))`,
        boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.35), inset 0 0 0 1px rgba(255,255,255,0.08)',
      }}
    >
      {picture ? (
        // a local object URL: there is nothing for next/image to optimise
        <img
          src={picture}
          alt=""
          draggable={false}
          className="absolute inset-0 h-full w-full object-cover"
        />
      ) : null}
    </div>
  );
}
