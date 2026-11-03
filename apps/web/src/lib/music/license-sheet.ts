'use client';
import { useEffect, useState } from 'react';
import { ALLOWED_LICENSES, LICENSE_URL, SELF_SOURCE, isHttpUrl } from '@swarmplay/core';

/** Licenses with a canonical text, so no link has to be typed (artist-granted needs its own link: not offered here). */
export const SHARE_LICENSES = ALLOWED_LICENSES.filter((l) => LICENSE_URL[l] !== null);

export interface LicenseChoice {
  license: (typeof SHARE_LICENSES)[number];
  /** "own": the sharer made the music (no link). "link": free-licensed music from elsewhere (needs the source page). */
  origin: 'own' | 'link';
  sourceLink: string;
}

const KEY = 'swarmplay.licenseChoice';
const CONSENT_KEY = 'swarmplay.shareConsent';
const DEFAULT: LicenseChoice = { license: 'CC-BY-4.0', origin: 'own', sourceLink: '' };

/**
 * The license answers for songs this person shares, asked ONCE. Every shared song must record a license, a source and
 * a rights confirmation (project rule), so the first share shows a small sheet; after that the answers are remembered
 * on this device and adding songs is just picking files. `reset()` brings the sheet back to change them.
 */
export function useLicenseChoice() {
  const [choice, setChoice] = useState<LicenseChoice>(DEFAULT);
  /** 'unknown' until read after mount (so the server render and the first client render match). */
  const [consent, setConsent] = useState<'unknown' | 'yes' | 'no'>('unknown');
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<LicenseChoice>;
      setChoice({
        license: SHARE_LICENSES.find((l) => l === saved.license) ?? DEFAULT.license,
        origin: saved.origin === 'link' ? 'link' : 'own',
        sourceLink: typeof saved.sourceLink === 'string' ? saved.sourceLink : '',
      });
      setConsent(localStorage.getItem(CONSENT_KEY) === '1' ? 'yes' : 'no');
    } catch {
      setConsent('no');
    }
  }, []);
  /** Remember the answers and the rights confirmation (call after a successful first share). */
  const giveConsent = () => {
    try {
      localStorage.setItem(KEY, JSON.stringify(choice));
      localStorage.setItem(CONSENT_KEY, '1');
    } catch {
      // storage unavailable: just ask again next time
    }
    setConsent('yes');
  };
  const reset = () => {
    try {
      localStorage.removeItem(CONSENT_KEY);
    } catch {
      // nothing to clear
    }
    setConsent('no');
  };
  /** The fields every shared song records. `error` is set when the choice is incomplete. */
  const meta = () => {
    const licenseUrl = LICENSE_URL[choice.license] ?? '';
    if (choice.origin === 'own')
      return { licenseUrl, sourceUrl: SELF_SOURCE, license: choice.license };
    if (!isHttpUrl(choice.sourceLink.trim()))
      return {
        licenseUrl,
        sourceUrl: '',
        license: choice.license,
        error: 'Add the page the music comes from, or choose "My own music".',
      };
    return { licenseUrl, sourceUrl: choice.sourceLink.trim(), license: choice.license };
  };
  return { choice, setChoice, consent, giveConsent, reset, meta };
}
