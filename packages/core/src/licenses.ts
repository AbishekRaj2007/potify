/** Licenses a catalog entry may declare. "artist-granted" requires a source_url proving the grant. */
export const ALLOWED_LICENSES = [
  'CC0',
  'CC-BY-4.0',
  'CC-BY-SA-4.0',
  'CC-BY-NC-4.0',
  'CC-BY-NC-SA-4.0',
  'public-domain',
  'artist-granted',
] as const;
export type AllowedLicense = (typeof ALLOWED_LICENSES)[number];

/**
 * The canonical text of each license, so sharing a song does not need a link typed in. `artist-granted` has no
 * canonical text (the grant is whatever the artist wrote), so it always needs a link.
 */
export const LICENSE_URL: Record<AllowedLicense, string | null> = {
  CC0: 'https://creativecommons.org/publicdomain/zero/1.0/',
  'CC-BY-4.0': 'https://creativecommons.org/licenses/by/4.0/',
  'CC-BY-SA-4.0': 'https://creativecommons.org/licenses/by-sa/4.0/',
  'CC-BY-NC-4.0': 'https://creativecommons.org/licenses/by-nc/4.0/',
  'CC-BY-NC-SA-4.0': 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
  'public-domain': 'https://creativecommons.org/publicdomain/mark/1.0/',
  'artist-granted': null,
};

/**
 * Source value for songs the sharer says are their OWN work: there is no page to link to. It is a fixed marker, not a
 * URL, so it cannot point anywhere; it records that the sharer made the claim (together with their rights confirmation).
 */
export const SELF_SOURCE = 'self:own-work';
export const isValidSource = (s: unknown): s is string => s === SELF_SOURCE || isHttpUrl(s);

export const isHttpUrl = (s: unknown): s is string => {
  if (typeof s !== 'string' || s.length > 2048) return false;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
};

// eslint-disable-next-line no-control-regex -- stripping control characters is the point of this regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;

/** Strip control chars and collapse whitespace. Metadata is only ever rendered as text, but keep it tidy. */
export const cleanText = (s: string): string =>
  s.replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim();
