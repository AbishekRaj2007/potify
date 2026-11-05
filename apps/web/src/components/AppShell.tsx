'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Suspense, type ComponentType, type ReactNode, type SVGProps } from 'react';
import { DebugPanel } from './DebugPanel';
import { GlassFx } from './GlassFx';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ChartIcon,
  DownloadIcon,
  HeartIcon,
  HomeIcon,
  HomeOutline,
  LibraryIcon,
  LogoMark,
  NoteIcon,
  SearchIcon,
  SlidersIcon,
  UploadIcon,
  WifiIcon,
} from './icons';
import { NowPlayingBar } from './NowPlayingBar';
import { PlayerProvider } from './PlayerProvider';
import { QueuePanel } from './QueuePanel';
import { Toasts } from './Toasts';
import { TopSearch } from './TopSearch';

type Icon = ComponentType<SVGProps<SVGSVGElement>>;

/** The library rows: a red icon and a name, like the sidebar of Apple Music. */
const LIBRARY: Array<{ href: string; label: string; Icon: Icon }> = [
  { href: '/liked', label: 'Liked songs', Icon: HeartIcon },
  { href: '/library', label: 'Offline', Icon: DownloadIcon },
  { href: '/music', label: 'My music', Icon: NoteIcon },
  { href: '/nearby', label: 'Nearby', Icon: WifiIcon },
  { href: '/publish', label: 'Publish', Icon: UploadIcon },
  { href: '/stats', label: 'Stats', Icon: ChartIcon },
  { href: '/settings', label: 'Settings', Icon: SlidersIcon },
];

const MOBILE_TABS: Array<{ href: string; label: string; Icon: Icon }> = [
  { href: '/', label: 'Home', Icon: HomeIcon },
  { href: '/search', label: 'Search', Icon: SearchIcon },
  { href: '/music', label: 'My music', Icon: NoteIcon },
  { href: '/nearby', label: 'Nearby', Icon: WifiIcon },
  { href: '/settings', label: 'Settings', Icon: SlidersIcon },
];

function TopBar() {
  const router = useRouter();
  const path = usePathname();
  const round =
    'glass-thin grid h-9 w-9 place-items-center rounded-full text-fg transition active:scale-95 hover:bg-surface-2';
  return (
    <div className="sticky top-0 z-10 flex h-16 items-center justify-between px-4 md:px-8">
      <div className="flex shrink-0 gap-2">
        <button className={round} aria-label="Go back" onClick={() => router.back()}>
          <ArrowLeftIcon className="h-4 w-4" />
        </button>
        <button className={round} aria-label="Go forward" onClick={() => router.forward()}>
          <ArrowRightIcon className="h-4 w-4" />
        </button>
      </div>
      {path.startsWith('/search') ? (
        <div className="mx-4 flex min-w-0 flex-1 justify-start">
          <Suspense fallback={null}>
            <TopSearch />
          </Suspense>
        </div>
      ) : null}
      <Link
        href="/settings"
        aria-label="Profile"
        className="grid h-9 w-9 place-items-center rounded-full bg-gradient-to-br from-[#ff6a7a] to-[#fa243c] text-xs font-bold text-white shadow-md shadow-[#fa243c]/30 transition active:scale-95"
      >
        S
      </Link>
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const active = (href: string) => (href === '/' ? path === '/' : path.startsWith(href));

  const rowClass = (on: boolean) =>
    `flex items-center gap-3 rounded-xl px-3 py-2 text-[15px] font-medium transition ${on ? 'bg-surface-2 text-fg' : 'text-fg/85 hover:bg-surface'}`;

  return (
    <PlayerProvider>
      <div className="flex h-dvh flex-col">
        <div className="flex min-h-0 flex-1 gap-3 p-3 pb-0 md:pb-3">
          {/* Sidebar: one floating sheet of glass */}
          <aside className="glass hidden w-[260px] shrink-0 flex-col rounded-[28px] md:flex lg:w-[290px]">
            <nav aria-label="Main" className="flex flex-col gap-1 px-3 pt-5">
              <Link href="/" className="mb-4 flex items-center gap-2.5 px-2">
                <LogoMark />
                <span className="text-xl font-bold tracking-tight">Swarmplay</span>
              </Link>
              <Link
                href="/search"
                aria-current={path.startsWith('/search') ? 'page' : undefined}
                className={`mb-2 flex items-center gap-2 rounded-xl bg-input px-3 py-2 text-[15px] ${path.startsWith('/search') ? 'text-fg ring-2 ring-accent/60' : 'text-muted'}`}
              >
                <SearchIcon className="h-4 w-4" />
                Search
              </Link>
              <Link
                href="/"
                aria-current={path === '/' ? 'page' : undefined}
                className={rowClass(path === '/')}
              >
                {path === '/' ? (
                  <HomeIcon className="text-accent h-5 w-5" />
                ) : (
                  <HomeOutline className="text-accent h-5 w-5" />
                )}
                Home
              </Link>
            </nav>

            <section aria-label="Your Library" className="flex min-h-0 flex-1 flex-col pt-4">
              <header className="text-muted flex items-center gap-2 px-5 pb-1 text-xs font-semibold tracking-wide uppercase">
                <LibraryIcon className="h-4 w-4" />
                <span>Library</span>
              </header>
              <ul className="min-h-0 flex-1 overflow-y-auto px-3 pb-2">
                {LIBRARY.map(({ href, label, Icon }) => (
                  <li key={href}>
                    <Link
                      href={href}
                      aria-current={active(href) ? 'page' : undefined}
                      className={rowClass(active(href))}
                    >
                      <Icon className="text-accent h-5 w-5" />
                      {label}
                    </Link>
                  </li>
                ))}
              </ul>
              <p className="text-subtle px-5 pb-4 text-xs">
                No account. This device is the database: your catalog, cache and settings never
                leave it.
              </p>
            </section>
          </aside>

          <main id="main" className="relative min-w-0 flex-1 overflow-y-auto rounded-[28px]">
            <TopBar />
            <div className="px-4 pt-2 pb-28 md:px-8 md:pb-10">{children}</div>
          </main>
          <QueuePanel />
        </div>

        <NowPlayingBar />

        {/* Phones: the sidebar becomes a floating glass tab bar */}
        <nav
          aria-label="Tabs"
          className="glass-strong mx-3 mb-3 flex shrink-0 justify-around rounded-[26px] py-2 md:hidden"
        >
          {MOBILE_TABS.map(({ href, label, Icon }) => (
            <Link
              key={href}
              href={href}
              aria-current={active(href) ? 'page' : undefined}
              className={`flex flex-col items-center gap-0.5 px-2 text-[11px] font-medium ${active(href) ? 'text-accent' : 'text-muted'}`}
            >
              <Icon className="h-6 w-6" />
              {label}
            </Link>
          ))}
        </nav>
      </div>
      <Toasts />
      <DebugPanel />
      <GlassFx />
    </PlayerProvider>
  );
}
