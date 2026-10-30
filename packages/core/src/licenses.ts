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
