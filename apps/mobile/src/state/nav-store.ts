import { create } from 'zustand';

/** The five tabs of the web app at phone width (AppShell's MOBILE_TABS). */
export type Tab = 'home' | 'search' | 'music' | 'nearby' | 'settings';

/** Pages opened on top of a tab (the web's /liked, /library and /track/[id]). */
export type Route = { name: 'liked' } | { name: 'offline' } | { name: 'track'; id: string };

interface NavState {
  tab: Tab;
  stack: Route[];
  go(tab: Tab): void;
  push(route: Route): void;
  /** Returns false when there is nothing to go back to (Android then leaves the app). */
  back(): boolean;
}

/**
 * Tiny navigation: a tab plus a stack of pages over it. Enough for this app, and no navigation library to keep
 * in step with React Native releases.
 */
export const useNav = create<NavState>((set, get) => ({
  tab: 'home',
  stack: [],
  go: (tab) => set({ tab, stack: [] }),
  push: (route) => set({ stack: [...get().stack, route] }),
  back() {
    const { stack, tab } = get();
    if (stack.length > 0) {
      set({ stack: stack.slice(0, -1) });
      return true;
    }
    if (tab !== 'home') {
      set({ tab: 'home' });
      return true;
    }
    return false;
  },
}));
