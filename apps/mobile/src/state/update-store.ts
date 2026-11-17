import { create } from 'zustand';
import { SITE_URL } from '../config';
import version from '../../version.json';

/**
 * "Is there a newer version?" for an app installed by direct download (no Play Store to update it). The site serves
 * android-latest.json (written by `pnpm mobile:release`); the app only compares version numbers and sends people to
 * the site's own download page, never to a link inside the file. Android itself refuses an update that is not signed
 * with the same key, so a forged file could at worst show a wrong "update available" note.
 */
export const APP_VERSION = version as { versionName: string; versionCode: number };
export const DOWNLOAD_PAGE = `${SITE_URL}/download`;

interface UpdateState {
  available: { versionName: string; versionCode: number } | null;
  check(): Promise<void>;
}

/** Pure: is `latest` (untrusted JSON) a valid, newer release than the installed one? */
export function newerRelease(
  latest: unknown,
  installedCode: number,
): { versionName: string; versionCode: number } | null {
  const l = latest as { versionName?: unknown; versionCode?: unknown } | null;
  if (!l || typeof l.versionName !== 'string' || !/^\d+\.\d+\.\d+$/.test(l.versionName))
    return null;
  if (typeof l.versionCode !== 'number' || !Number.isInteger(l.versionCode)) return null;
  return l.versionCode > installedCode
    ? { versionName: l.versionName, versionCode: l.versionCode }
    : null;
}

export const useUpdate = create<UpdateState>((set) => ({
  available: null,
  async check() {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 8000);
    try {
      const res = await fetch(`${SITE_URL}/android-latest.json`, { signal: ctl.signal });
      if (!res.ok) return; // no release published yet: nothing to say
      set({ available: newerRelease(await res.json(), APP_VERSION.versionCode) });
    } catch {
      // offline or blocked: try again next start
    } finally {
      clearTimeout(timer);
    }
  },
}));
