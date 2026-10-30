/** SHA-256 helpers using the platform's Web Crypto (browser and Node >= 20). */

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));

export function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += HEX[b];
  return out;
}

export async function sha256Hex(data: Uint8Array | ArrayBuffer): Promise<string> {
  const buf = data instanceof Uint8Array ? (data.slice().buffer as ArrayBuffer) : data;
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return toHex(new Uint8Array(digest));
}

export const isSha256Hex = (s: string): boolean => /^[0-9a-f]{64}$/.test(s);
export const isInfohashHex = (s: string): boolean => /^[0-9a-f]{40}$/.test(s);
