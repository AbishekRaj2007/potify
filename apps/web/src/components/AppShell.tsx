'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Suspense, type ComponentType, type ReactNode, type SVGProps } from 'react';
import { DebugPanel } from './DebugPanel';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ChartIcon,
  DownloadIcon,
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

/** The "Your Library" rows: a coloured tile, a title and a one-line description, like playlists in the original. */
const LIBRARY: Array<{ href: string; label: string; sub: string; Icon: Icon; tile: string }> = [
  {
    href: '/library',
    label: 'Offline',
    sub: 'Saved on this device',
    Icon: DownloadIcon,
    tile: 'from-[#4000f4] to-[#8d8df5]',
  },
  {
    href: '/music',
    label: 'My music',
    sub: 'Your private folder',
    Icon: NoteIcon,
    tile: 'from-[#1e3264] to-[#509bf5]',
  },
  {
    href: '/nearby',
    label: 'Nearby',
    sub: 'Share on this wifi',
    Icon: WifiIcon,
    tile: 'from-[#0d7377] to-[#1ed760]',
  },
  {
    href: '/publish',
    label: 'Publish',
    sub: 'Make your own channel',
    Icon: UploadIcon,
    tile: 'from-[#8d3b1b] to-[#ff9e5e]',
  },
  {
    href: '/stats',
    label: 'Stats',
    sub: 'Your listening',
    Icon: ChartIcon,
    tile: 'from-[#6a1b9a] to-[#e91e8c]',
  },
  {
    href: '/settings',
    label: 'Settings',
    sub: 'Storage and network',
    Icon: SlidersIcon,
    tile: 'from-[#2a2a2a] to-[#7c7c7c]',
  },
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
    'grid h-8 w-8 place-items-center rounded-full bg-black/70 text-white transition hover:bg-black';
  return (
    <div className="sticky top-0 z-10 flex h-16 items-center justify-between px-4 md:px-6">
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
        className="grid h-8 w-8 place-items-center rounded-full bg-[#535353] p-0.5 text-xs font-bold text-white transition hover:scale-105"
      >
        <span className="grid h-full w-full place-items-center rounded-full bg-black/50">S</span>
      </Link>
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const active = (href: string) => (href === '/' ? path === '/' : path.startsWith(href));

  return (
    <PlayerProvider>
      <div className="flex h-dvh flex-col bg-canvas">
        <div className="flex min-h-0 flex-1 gap-2 p-2 pb-0">
          {/* Left column: two rounded panels, like the original */}
          <aside className="hidden w-[280px] shrink-0 flex-col gap-2 md:flex lg:w-[320px]">
            <nav aria-label="Main" className="bg-bg flex flex-col gap-1 rounded-lg px-3 py-4">
              <Link href="/" className="mb-3 flex items-center gap-2 px-3">
                <LogoMark />
                <span className="text-xl font-extrabold tracking-tight">Swarmplay</span>
              </Link>
              <Link
                href="/"
                aria-current={path === '/' ? 'page' : undefined}
                className={`flex items-center gap-4 rounded-md px-3 py-2 text-base font-bold transition ${path === '/' ? 'text-white' : 'text-muted hover:text-white'}`}
              >
                {path === '/' ? (
                  <HomeIcon className="h-6 w-6" />
                ) : (
                  <HomeOutline className="h-6 w-6" />
                )}
                Home
              </Link>
              <Link
                href="/search"
                aria-current={path.startsWith('/search') ? 'page' : undefined}
                className={`flex items-center gap-4 rounded-md px-3 py-2 text-base font-bold transition ${path.startsWith('/search') ? 'text-white' : 'text-muted hover:text-white'}`}
              >
                <SearchIcon className="h-6 w-6" />
                Search
              </Link>
            </nav>

            <section
              aria-label="Your Library"
              className="bg-bg flex min-h-0 flex-1 flex-col rounded-lg"
            >
              <header className="text-muted flex items-center gap-3 px-5 pt-4 pb-2 font-bold">
                <LibraryIcon className="h-6 w-6" />
                <span>Your Library</span>
              </header>
              <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
                {LIBRARY.map(({ href, label, sub, Icon, tile }) => (
                  <li key={href}>
                    <Link
                      href={href}
                      aria-current={active(href) ? 'page' : undefined}
                      className={`flex items-center gap-3 rounded-md p-2 transition ${active(href) ? 'bg-surface-2' : 'hover:bg-surface'}`}
                    >
                      <span
                        className={`grid h-12 w-12 shrink-0 place-items-center rounded-md bg-gradient-to-br ${tile}`}
                      >
                        <Icon className="h-5 w-5 text-white" />
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-white">{label}</span>
                        <span className="text-muted block truncate text-sm">{sub}</span>
                      </span>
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

          <main
            id="main"
            className="relative min-w-0 flex-1 overflow-y-auto rounded-lg"
            style={{ background: 'linear-gradient(180deg, #232323 0, #121212 340px)' }}
          >
            <TopBar />
            <div className="px-4 pt-2 pb-10 md:px-6">{children}</div>
          </main>
          <QueuePanel />
        </div>

        <NowPlayingBar />

        {/* Phones: the sidebar becomes a tab bar */}
        <nav
          aria-label="Tabs"
          className="bg-bg flex shrink-0 justify-around border-t border-black py-1.5 md:hidden"
        >
          {MOBILE_TABS.map(({ href, label, Icon }) => (
            <Link
              key={href}
              href={href}
              aria-current={active(href) ? 'page' : undefined}
              className={`flex flex-col items-center gap-0.5 px-2 text-[11px] ${active(href) ? 'text-white' : 'text-muted'}`}
            >
              <Icon className="h-6 w-6" />
              {label}
            </Link>
          ))}
        </nav>
      </div>
      <Toasts />
      <DebugPanel />
    </PlayerProvider>
  );
}
