/**
 * ALAC (Apple Lossless) also lives in an `.m4a` file, so the `ftyp` check above cannot tell it from AAC. Chrome cannot
 * play it, so it must be converted: look for a sample description (`stsd`) whose first entry's format is `alac`.
 * A false positive only costs one needless conversion, so a plain scan is enough.
 */
export function isAlacM4a(b: Uint8Array): boolean {
  const tag = (at: number, str: string) =>
    str.split('').every((c, i) => b[at + i] === c.charCodeAt(0));
  for (let i = b.indexOf(0x73); i !== -1 && i + 16 <= b.length; i = b.indexOf(0x73, i + 1))
    if (tag(i, 'stsd') && tag(i + 16, 'alac')) return true;
  return false;
}
