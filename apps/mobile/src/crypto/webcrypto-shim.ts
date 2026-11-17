import { gcm } from '@noble/ciphers/aes';
import { ed25519 } from '@noble/curves/ed25519';
import { sha1 } from '@noble/hashes/legacy';
import { sha256 } from '@noble/hashes/sha2';

/**
 * React Native's JS engine (Hermes) has no `crypto.subtle`. This shim implements exactly the calls the app needs,
 * backed by @noble (audited, pure JS, no native code):
 *  - packages/core, to *read* channels: SHA-256 digest, raw Ed25519 public key import, Ed25519 verify;
 *  - trystero (Nearby), to meet peers through Nostr relays: SHA-1 and SHA-256 digests (room topics) and AES-GCM
 *    (the signalling messages are encrypted with a key derived from the room).
 *
 * Signing and key generation are deliberately missing: the phone app never publishes, so it never holds a private
 * key. Any other call throws instead of silently returning something wrong. (Random numbers come from
 * react-native-get-random-values, the OS generator.)
 */

type Bytes = ArrayBuffer | ArrayBufferView;

const toU8 = (b: Bytes): Uint8Array =>
  b instanceof ArrayBuffer
    ? new Uint8Array(b)
    : new Uint8Array(b.buffer, b.byteOffset, b.byteLength);

const toBuffer = (u: Uint8Array): ArrayBuffer =>
  u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;

const algName = (a: unknown): string =>
  (typeof a === 'string' ? a : ((a as { name?: unknown } | null)?.name ?? ''))
    .toString()
    .toUpperCase();

/** What `importKey` hands back: an opaque key object holding the raw key bytes. */
interface ShimKey {
  readonly type: 'public' | 'secret';
  readonly algorithm: { name: 'Ed25519' | 'AES-GCM' };
  readonly usages: readonly string[];
  readonly raw: Uint8Array;
}

const unsupported = (what: string) =>
  Promise.reject(new Error(`crypto.subtle.${what} is not available in the mobile app`));

/** AES-GCM parameters as WebCrypto takes them: an IV and the default 128-bit tag. */
function gcmParams(algorithm: unknown, key: ShimKey, usage: 'encrypt' | 'decrypt') {
  const p = algorithm as { name?: unknown; iv?: Bytes; tagLength?: number; additionalData?: Bytes };
  if (algName(p) !== 'AES-GCM' || key?.algorithm?.name !== 'AES-GCM' || !key.usages.includes(usage))
    return null;
  if (!p.iv || (p.tagLength !== undefined && p.tagLength !== 128) || p.additionalData) return null;
  return gcm(key.raw, toU8(p.iv).slice());
}

export const subtleShim = {
  async digest(algorithm: unknown, data: Bytes): Promise<ArrayBuffer> {
    const name = algName(algorithm);
    if (name === 'SHA-256') return toBuffer(sha256(toU8(data)));
    if (name === 'SHA-1') return toBuffer(sha1(toU8(data))); // only for trystero's room topic names
    return unsupported(`digest(${name})`);
  },

  async importKey(
    format: string,
    keyData: Bytes,
    algorithm: unknown,
    _extractable: boolean,
    usages: string[],
  ): Promise<ShimKey> {
    const name = algName(algorithm);
    const raw = toU8(keyData).slice();
    if (format === 'raw' && name === 'ED25519' && usages.every((u) => u === 'verify')) {
      if (raw.length !== 32) throw new Error('An Ed25519 public key is 32 bytes.');
      return { type: 'public', algorithm: { name: 'Ed25519' }, usages, raw };
    }
    if (
      format === 'raw' &&
      name === 'AES-GCM' &&
      usages.every((u) => u === 'encrypt' || u === 'decrypt')
    ) {
      if (![16, 24, 32].includes(raw.length)) throw new Error('An AES key is 16, 24 or 32 bytes.');
      return { type: 'secret', algorithm: { name: 'AES-GCM' }, usages, raw };
    }
    return unsupported(`importKey(${format}, ${name}, ${usages.join('+')})`);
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

  async encrypt(algorithm: unknown, key: ShimKey, data: Bytes): Promise<ArrayBuffer> {
    const cipher = gcmParams(algorithm, key, 'encrypt');
    if (!cipher) return unsupported('encrypt');
    return toBuffer(cipher.encrypt(toU8(data)));
  },

  async decrypt(algorithm: unknown, key: ShimKey, data: Bytes): Promise<ArrayBuffer> {
    const cipher = gcmParams(algorithm, key, 'decrypt');
    if (!cipher) return unsupported('decrypt');
    // A wrong key or a tampered message makes decrypt throw (the tag does not match), exactly like WebCrypto.
    return toBuffer(cipher.decrypt(toU8(data)));
  },

  sign: () => unsupported('sign'),
  generateKey: () => unsupported('generateKey'),
  exportKey: () => unsupported('exportKey'),
};

/** Install the shim if the engine has no Web Crypto of its own (a real implementation always wins). */
export function installWebCryptoShim(target: { crypto?: unknown } = globalThis): void {
  const existing = target.crypto as { subtle?: unknown } | undefined;
  if (existing?.subtle) return;
  // Keep what is already there (getRandomValues from react-native-get-random-values) and add subtle.
  Object.defineProperty(target, 'crypto', {
    value: Object.assign(existing ?? {}, { subtle: subtleShim }),
    configurable: true,
    writable: true,
  });
}
