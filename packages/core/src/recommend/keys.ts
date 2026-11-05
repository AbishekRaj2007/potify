/**
 * Artist and album names are typed by humans and tags are inconsistent ("Daft Punk", "daft punk ", "Dáft  Punk"), so
 * compare them through one normal form. Empty after normalising means "unknown": it never matches anything.
 */
export function normKey(name: string | null | undefined): string {
  return (name ?? '')
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '') // accents
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Album names repeat across artists ("Greatest Hits"), so an album is identified together with its artist. */
export function albumKey(
  artist: string | null | undefined,
  album: string | null | undefined,
): string {
  const a = normKey(artist);
  const b = normKey(album);
  return a && b ? `${a}|${b}` : '';
}
