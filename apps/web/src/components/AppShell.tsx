'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { DebugPanel } from './DebugPanel';
import { NowPlayingBar } from './NowPlayingBar';
import { PlayerProvider } from './PlayerProvider';
import { Toasts } from './Toasts';

const NAV = [
  { href: '/', label: 'Library' },
  { href: '/search', label: 'Search' },
  { href: '/library', label: 'Offline' },
  { href: '/settings', label: 'Settings' },
  { href: '/music', label: 'My music' },
  { href: '/nearby', label: 'Nearby' },
  { href: '/publish', label: 'Publish' },
  { href: '/stats', label: 'Stats' },
];

export function AppShell({ children }: { children: ReactNode }) {
  const path = usePathname();
  return (
    <PlayerProvider>
      <div className="mx-auto flex min-h-dvh max-w-6xl flex-col md:flex-row">
        <aside className="border-border bg-surface/60 border-b p-4 md:sticky md:top-0 md:h-dvh md:w-56 md:shrink-0 md:border-r md:border-b-0">
          <Link href="/" className="mb-3 block text-lg font-semibold tracking-tight md:mb-6">
            Swarm<span className="text-accent">play</span>
          </Link>
          <nav aria-label="Main" className="flex gap-1 overflow-x-auto md:flex-col">
            {NAV.map((n) => {
              const active = n.href === '/' ? path === '/' : path.startsWith(n.href);
              return (
                <Link
                  key={n.href}
                  href={n.href}
                  aria-current={active ? 'page' : undefined}
                  className={`rounded-md px-3 py-1.5 text-sm whitespace-nowrap ${active ? 'bg-surface-2 text-fg' : 'text-muted hover:text-fg'}`}
                >
                  {n.label}
                </Link>
              );
            })}
          </nav>
          <p className="text-muted mt-3 hidden text-xs md:mt-8 md:block">
            No account. This device is the database: your catalog, cache and settings never leave
            it.
          </p>
        </aside>
        <main id="main" className="min-w-0 flex-1 px-4 pt-6 pb-40 md:px-8">
          {children}
        </main>
      </div>
      <NowPlayingBar />
      <Toasts />
      <DebugPanel />
    </PlayerProvider>
  );
}
