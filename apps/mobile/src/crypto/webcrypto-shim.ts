import { ed25519 } from '@noble/curves/ed25519';
import { sha256 } from '@noble/hashes/sha2';

/**
 * React Native's JS engine (Hermes) has no `crypto.subtle`, but packages/core verifies signed catalogs and audio
 * hashes through it. This shim implements exactly the calls core makes when *reading*: SHA-256 digest, importing a
 * raw Ed25519 public key, and Ed25519 verify. It is backed by @noble (audited, pure JS, no native code).
 *
 * Signing and key generation are deliberately missing: the phone app never publishes, so it never holds a private
 * key. Any other call throws instead of silently returning something wrong.
 */

type Bytes = ArrayBuffer | ArrayBufferView;

const toU8 = (b: Bytes): Uint8Array =>
  b instanceof ArrayBuffer
    ? new Uint8Array(b)
    : new Uint8Array(b.buffer, b.byteOffset, b.byteLength);

const algName = (a: unknown): string =>
  (typeof a === 'string' ? a : ((a as { name?: unknown } | null)?.name ?? ''))
    .toString()
    .toUpperCase();

/** What `importKey` hands back: an opaque key object holding the raw public key. */
interface ShimKey {
  readonly type: 'public';
  readonly algorithm: { name: 'Ed25519' };
  readonly raw: Uint8Array;
}

const unsupported = (what: string) =>
  Promise.reject(new Error(`crypto.subtle.${what} is not available in the mobile app`));

export const subtleShim = {
  async digest(algorithm: unknown, data: Bytes): Promise<ArrayBuffer> {
    if (algName(algorithm) !== 'SHA-256') return unsupported(`digest(${algName(algorithm)})`);
    const out = sha256(toU8(data));
    return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
  },

  async importKey(
    format: string,
    keyData: Bytes,
    algorithm: unknown,
    _extractable: boolean,
    usages: string[],
  ): Promise<ShimKey> {
    if (format !== 'raw' || algName(algorithm) !== 'ED25519' || usages.some((u) => u !== 'verify'))
      return unsupported(`importKey(${format}, ${algName(algorithm)}, ${usages.join('+')})`);
    const raw = toU8(keyData).slice();
    if (raw.length !== 32) throw new Error('An Ed25519 public key is 32 bytes.');
    return { type: 'public', algorithm: { name: 'Ed25519' }, raw };
  },

  async verify(algorithm: unknown, key: ShimKey, signature: Bytes, data: Bytes): Promise<boolean> {
    if (algName(algorithm) !== 'ED25519' || key?.algorithm?.name !== 'Ed25519')
      return unsupported(`verify(${algName(algorithm)})`);
    try {
      return ed25519.verify(toU8(signature), toU8(data), key.raw);
    } catch {
      return false; // malformed signature or key bytes: not valid, never an exception that could be mistaken for "ok"
    }
  },

  sign: () => unsupported('sign'),
  generateKey: () => unsupported('generateKey'),
  exportKey: () => unsupported('exportKey'),
};

/** Install the shim if the engine has no Web Crypto of its own (a real implementation always wins). */
export function installWebCryptoShim(target: { crypto?: unknown } = globalThis): void {
  const existing = target.crypto as { subtle?: unknown } | undefined;
  if (existing?.subtle) return;
  Object.defineProperty(target, 'crypto', {
    value: { ...(existing ?? {}), subtle: subtleShim },
    configurable: true,
    writable: true,
  });
}
