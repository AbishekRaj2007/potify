/** Generated cover art: a gradient derived from the file hash (no image requests, no copyright issues). */
export function Cover({
  seed,
  size = 44,
  className = '',
}: {
  seed: string;
  size?: number;
  className?: string;
}) {
  const h1 = parseInt(seed.slice(0, 4) || '0', 16) % 360;
  const h2 = (h1 + 40 + (parseInt(seed.slice(4, 6) || '0', 16) % 80)) % 360;
  return (
    <div
      aria-hidden
      className={`shrink-0 rounded-[10px] ${className}`}
      style={{
        width: size,
        height: size,
        background: `linear-gradient(135deg, hsl(${h1} 70% 60%), hsl(${h2} 75% 42%))`,
        boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.35), inset 0 0 0 1px rgba(255,255,255,0.08)',
      }}
    />
  );
}
