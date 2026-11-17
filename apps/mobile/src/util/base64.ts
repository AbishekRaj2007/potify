/**
 * Base64 for whole song files. The native file module takes and returns base64 strings, and a 30 MB song is too big
 * for btoa(String.fromCharCode(...)) tricks, so this works on bytes directly with lookup tables.
 */
const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const REV = new Uint8Array(128).fill(255);
for (let i = 0; i < ABC.length; i++) REV[ABC.charCodeAt(i)] = i;

export function bytesToBase64(b: Uint8Array): string {
  const parts: string[] = [];
  const CHUNK = 3 * 4096; // build in pieces so huge files do not create one giant intermediate string
  for (let start = 0; start < b.length; start += CHUNK) {
    let out = '';
    const end = Math.min(b.length, start + CHUNK);
    for (let i = start; i < end; i += 3) {
      const n = ((b[i] ?? 0) << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
      out +=
        ABC.charAt((n >> 18) & 63) +
        ABC.charAt((n >> 12) & 63) +
        (i + 1 < end ? ABC.charAt((n >> 6) & 63) : '=') +
        (i + 2 < end ? ABC.charAt(n & 63) : '=');
    }
    parts.push(out);
  }
  return parts.join('');
}

export function base64ToBytes(s: string): Uint8Array {
  const clean = s.replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = REV[clean.charCodeAt(i)] ?? 0;
    const b = REV[clean.charCodeAt(i + 1)] ?? 0;
    const c = i + 2 < clean.length ? (REV[clean.charCodeAt(i + 2)] ?? 0) : 0;
    const d = i + 3 < clean.length ? (REV[clean.charCodeAt(i + 3)] ?? 0) : 0;
    const n = (a << 18) | (b << 12) | (c << 6) | d;
    out[o++] = (n >> 16) & 255;
    if (i + 2 < clean.length) out[o++] = (n >> 8) & 255;
    if (i + 3 < clean.length) out[o++] = n & 255;
  }
  return out.subarray(0, o);
}
