'use client';
import { useEffect, useState } from 'react';
import { getServices } from '@/lib/p2p/services';
import { CACHE_CHANGED } from './use-local-tracks';

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(n > 1024 ** 3 ? 0 : 1)} MB`;

export function StorageBar() {
  const [s, setS] = useState<{
    usage: number;
    cap: number;
    pinned: number;
    donated: number;
  } | null>(null);
  useEffect(() => {
    const load = async () => {
      const svc = await getServices();
      setS({
        usage: svc.cache.usageBytes,
        cap: svc.cache.capBytes,
        pinned: svc.cache.poolUsage('pinned'),
        donated: svc.cache.poolUsage('donated'),
      });
    };
    void load();
    window.addEventListener(CACHE_CHANGED, load);
    return () => window.removeEventListener(CACHE_CHANGED, load);
  }, []);
  if (!s) return null;
  const pct = (n: number) => `${Math.min(100, (n / Math.max(1, s.cap)) * 100)}%`;
  return (
    <div className="bg-surface rounded-lg p-4" aria-label="Storage usage">
      <div className="mb-3 flex items-baseline justify-between">
        <span className="font-bold">Storage used</span>
        <span className="text-muted text-sm">
          {mb(s.usage)} of {mb(s.cap)}
        </span>
      </div>
      <div
        className="flex h-1.5 overflow-hidden rounded-full bg-white/15"
        role="progressbar"
        aria-valuenow={Math.round(s.usage)}
        aria-valuemax={s.cap}
      >
        <div className="bg-accent" style={{ width: pct(s.pinned) }} title="Saved offline" />
        <div
          className="bg-white"
          style={{ width: pct(s.usage - s.pinned - s.donated) }}
          title="Recently played"
        />
        <div className="bg-warn" style={{ width: pct(s.donated) }} title="Donated to the network" />
      </div>
      <p className="text-muted mt-3 text-xs">
        <span className="text-accent">●</span> saved offline {mb(s.pinned)} ·{' '}
        <span className="text-white">●</span> recent {mb(s.usage - s.pinned - s.donated)} ·{' '}
        <span className="text-warn">●</span> donated {mb(s.donated)}
      </p>
    </div>
  );
}
