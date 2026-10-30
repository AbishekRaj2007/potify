import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { AppShell } from '@/components/AppShell';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Swarmplay', template: '%s · Swarmplay' },
  description:
    'A music player where the audio is served by a swarm of listeners, backed by an always-on seeder.',
  applicationName: 'Swarmplay',
  appleWebApp: { capable: true, title: 'Swarmplay', statusBarStyle: 'black-translucent' },
};

export const viewport: Viewport = {
  themeColor: '#0e0f13',
  colorScheme: 'dark light',
  width: 'device-width',
  initialScale: 1,
};

/**
 * The audio element + PlayerProvider live HERE (via AppShell), not in a page, so music keeps playing
 * while the user navigates (CLAUDE.md). Pages below this stay server components by default.
 */
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-theme="auto">
      <body className="min-h-dvh">
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
