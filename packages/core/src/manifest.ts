import { isAudioFormat } from './audio-format';
import { isInfohashHex, isSha256Hex } from './hash';
import { MAX_LOUDNESS_LUFS, MIN_LOUDNESS_LUFS } from './loudness';
import { ALLOWED_LICENSES, cleanText, isHttpUrl, isValidSource } from './licenses';
import { err, ok, type Result } from './result';
import type { AudioFormat, CatalogTrack } from './types';

/**
 * Signed catalog manifests: the database-free replacement for a central catalog.
 *
 * A *channel* publisher signs a manifest (Ed25519) listing tracks, each with its license and source,
 * plus a blocklist of banned content hashes. Every device keeps a verified copy in its own storage and
 * searches it locally. The app trusts a channel only through a PINNED public key: an unsigned, edited,
 * or wrongly-signed manifest is rejected, and any entry missing its license fields is dropped
 * (CLAUDE.md rule 1).
 */

export const MANIFEST_VERSION = 1;
export const MAX_TRACKS = 5000;
export const MAX_BLOCKED = 100_000;
const MAX_SIZE_BYTES = 200 * 1024 * 1024;
const MAX_DURATION_S = 60 * 60;
/** Mirrors per song (on top of the primary `webSeedUrl`). Each URL is also capped at 2048 chars by `isHttpUrl`. */
export const MAX_MIRRORS = 8;

export interface ManifestTrack {
  title: string;
  artist: string;
  album?: string;
  durationS: number;
  infohash: string;
  sha256: string;
  sizeBytes: number;
  format: AudioFormat;
  bitrateKbps: number;
  license: string;
  licenseUrl: string;
  sourceUrl: string;
  coverUrl?: string;
  webSeedUrl?: string;
  /** Mirrors of `webSeedUrl` (same bytes), in the order to try them. */
  mirrors?: string[];
  torrentUrl?: string;
  /**
   * Integrated loudness (ITU-R BS.1770, LUFS, -70 to 0, one decimal), measured by the publisher. Players turn loud
   * songs down with it (`loudnessFactor`). Optional: older catalogs and unmeasured songs simply play as they are.
   */
  loudnessLufs?: number;
}

export interface ChannelInfo {
  name: string;
  /** Raw Ed25519 public key, base64url. */
  publicKey: string;
  description?: string;
  /** Where "report this track" should go (a GitHub issues URL or a mailto: link). */
  reportUrl?: string;
}

export interface Manifest {
  v: typeof MANIFEST_VERSION;
  channel: ChannelInfo;
  /** Monotonic version. Devices refuse to go backwards (anti-rollback). */
  seq: number;
  updatedAt: string;
  tracks: ManifestTrack[];
  /** SHA-256 hashes that must never be fetched, seeded or kept. */
  blocked: string[];
}

export interface SignedManifest {
  manifest: Manifest;
  /** Ed25519 signature over canonicalJson(manifest), base64url. */
  signature: string;
}

export type ManifestError =
  | { code: 'malformed'; message: string }
  | { code: 'unsupported-version'; message: string }
  | { code: 'wrong-key'; message: string }
  | { code: 'bad-signature'; message: string };

export interface VerifiedManifest {
  manifest: Manifest;
  tracks: CatalogTrack[];
  blocked: ReadonlySet<string>;
  /** Entries that were dropped, and why (shown to the publisher, not the listener). */
  warnings: string[];
}

// ---- encoding helpers ----

export function b64urlEncode(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64urlDecode(s: string): Uint8Array {
  const pad = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob(pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Deterministic JSON (sorted keys, no whitespace) so signer and verifier hash identical bytes no matter
 * how the file was formatted or which tool produced it.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string')
    return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('canonicalJson: non-finite number');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object') {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(',')}}`;
  }
  throw new Error(`canonicalJson: unsupported value (${typeof value})`);
}

const toBuf = (u: Uint8Array): ArrayBuffer => u.slice().buffer as ArrayBuffer;
const utf8 = (s: string) => new TextEncoder().encode(s);

// ---- keys + signing (publisher side; also used by tests) ----

export async function generateChannelKeys(): Promise<{ publicKey: string; privateKey: string }> {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const priv = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  return { publicKey: b64urlEncode(pub), privateKey: b64urlEncode(priv) };
}

export async function signManifest(
  manifest: Manifest,
  privateKey: string,
): Promise<SignedManifest> {
  const key = await crypto.subtle.importKey(
    'pkcs8',
    toBuf(b64urlDecode(privateKey)),
    { name: 'Ed25519' },
    false,
    ['sign'],
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign({ name: 'Ed25519' }, key, toBuf(utf8(canonicalJson(manifest)))),
  );
  return { manifest, signature: b64urlEncode(sig) };
}

// ---- verification (every device) ----

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown, max: number): string | null =>
  typeof v === 'string' && cleanText(v).length > 0 && v.length <= max ? cleanText(v) : null;
const optText = (v: unknown, max: number): string | undefined => text(v, max) ?? undefined;
const optUrl = (v: unknown): string | undefined => (isHttpUrl(v) ? v : undefined);

/**
 * Mirrors are optional, but if present they must be well formed: the list is signed, so a malformed one means
 * the publisher's tooling is broken, and the entry is dropped (with a warning) rather than half-used.
 */
function parseMirrors(v: unknown): Result<string[] | undefined, string> {
  if (v === undefined) return ok(undefined);
  if (!Array.isArray(v)) return err('mirrors must be a list');
  if (v.length > MAX_MIRRORS) return err(`at most ${MAX_MIRRORS} mirrors`);
  if (!v.every(isHttpUrl)) return err('every mirror must be an http(s) URL');
  return ok(v.length ? (v as string[]) : undefined);
}

/**
 * Loudness is optional, but signed: a value outside the range a measurement can give means broken tooling, and the
 * entry is dropped like a malformed mirror list, rather than letting a bogus number mute or blast a song.
 */
function parseLoudness(v: unknown): Result<number | undefined, string> {
  if (v === undefined) return ok(undefined);
  if (
    typeof v !== 'number' ||
    !Number.isFinite(v) ||
    v < MIN_LOUDNESS_LUFS ||
    v > MAX_LOUDNESS_LUFS
  )
    return err(`loudnessLufs must be a number from ${MIN_LOUDNESS_LUFS} to ${MAX_LOUDNESS_LUFS}`);
  return ok(Math.round(v * 10) / 10);
}

/** Validate one entry. Returns the clean track or the reason it was rejected. */
function parseTrack(raw: unknown): Result<ManifestTrack, string> {
  if (!isObj(raw)) return err('not an object');
  const title = text(raw.title, 200);
  const artist = text(raw.artist, 200);
  if (!title || !artist) return err('title and artist are required');
  const infohash = typeof raw.infohash === 'string' ? raw.infohash.toLowerCase() : '';
  const sha256 = typeof raw.sha256 === 'string' ? raw.sha256.toLowerCase() : '';
  if (!isInfohashHex(infohash)) return err('bad infohash');
  if (!isSha256Hex(sha256)) return err('bad sha256');
  // Hard rule: no license, no listing.
  if (
    typeof raw.license !== 'string' ||
    !(ALLOWED_LICENSES as readonly string[]).includes(raw.license)
  )
    return err(`license "${String(raw.license)}" is not allowed`);
  if (!isHttpUrl(raw.licenseUrl)) return err('licenseUrl must be an http(s) URL');
  if (!isValidSource(raw.sourceUrl))
    return err('sourceUrl must be an http(s) URL or the own-work marker');
  const size = raw.sizeBytes;
  const dur = raw.durationS;
  if (typeof size !== 'number' || !Number.isInteger(size) || size <= 0 || size > MAX_SIZE_BYTES)
    return err('bad sizeBytes');
  if (typeof dur !== 'number' || !(dur > 0) || dur > MAX_DURATION_S) return err('bad durationS');
  const bitrate = raw.bitrateKbps;
  if (typeof bitrate !== 'number' || !(bitrate > 0) || bitrate > 10_000)
    return err('bad bitrateKbps');
  if (!isAudioFormat(raw.format)) return err('bad format');
  const mirrors = parseMirrors(raw.mirrors);
  if (!mirrors.ok) return mirrors;
  const loudness = parseLoudness(raw.loudnessLufs);
  if (!loudness.ok) return loudness;
  return ok({
    title,
    artist,
    album: optText(raw.album, 200),
    durationS: Math.round(dur),
    infohash,
    sha256,
    sizeBytes: size,
    format: raw.format,
    bitrateKbps: Math.round(bitrate),
    license: raw.license,
    licenseUrl: raw.licenseUrl,
    sourceUrl: raw.sourceUrl,
    coverUrl: optUrl(raw.coverUrl),
    webSeedUrl: optUrl(raw.webSeedUrl),
    mirrors: mirrors.value,
    torrentUrl: optUrl(raw.torrentUrl),
    ...(loudness.value !== undefined ? { loudnessLufs: loudness.value } : {}),
  });
}

export const toCatalogTrack = (t: ManifestTrack): CatalogTrack => ({
  // The infohash is the identity of a track everywhere on-device (routes, cache keys, swarm).
  id: t.infohash,
  title: t.title,
  artist: t.artist,
  album: t.album ?? null,
  durationS: t.durationS,
  infohash: t.infohash,
  sha256: t.sha256,
  sizeBytes: t.sizeBytes,
  format: t.format,
  bitrateKbps: t.bitrateKbps,
  license: t.license,
  licenseUrl: t.licenseUrl,
  sourceUrl: t.sourceUrl,
  coverUrl: t.coverUrl ?? null,
  webSeedUrl: t.webSeedUrl ?? null,
  ...(t.mirrors?.length ? { mirrors: [...t.mirrors] } : {}),
  torrentUrl: t.torrentUrl ?? null,
  ...(t.loudnessLufs !== undefined ? { loudnessLufs: t.loudnessLufs } : {}),
  uploaderId: null,
  status: 'active',
  playCount: 0,
});

/**
 * Every HTTP address of a song, primary first, then mirrors, without duplicates. Every consumer (fetcher,
 * player, torrent url-list, phone app) reads sources through this one helper so the order is the same everywhere.
 */
export function webSeedUrls(t: {
  webSeedUrl?: string | null;
  mirrors?: readonly string[] | null;
}): string[] {
  const out: string[] = [];
  for (const u of [t.webSeedUrl, ...(t.mirrors ?? [])])
    if (typeof u === 'string' && isHttpUrl(u) && !out.includes(u)) out.push(u);
  return out;
}

/**
 * Verify a downloaded manifest against the PINNED public key of the channel the user subscribed to.
 * Never throws on bad input: untrusted data produces a typed error.
 */
export async function verifyManifest(
  input: unknown,
  pinnedPublicKey: string,
): Promise<Result<VerifiedManifest, ManifestError>> {
  const bad = (code: ManifestError['code'], message: string) =>
    err({ code, message } as ManifestError);
  if (!isObj(input) || !isObj(input.manifest) || typeof input.signature !== 'string')
    return bad('malformed', 'Not a signed manifest.');
  const m = input.manifest;
  if (m.v !== MANIFEST_VERSION)
    return bad('unsupported-version', `Unsupported manifest version ${String(m.v)}.`);
  if (!isObj(m.channel) || typeof m.channel.publicKey !== 'string')
    return bad('malformed', 'Missing channel key.');
  if (m.channel.publicKey !== pinnedPublicKey)
    return bad(
      'wrong-key',
      'This manifest is signed by a different key than the one you subscribed to.',
    );
  if (
    !Array.isArray(m.tracks) ||
    !Array.isArray(m.blocked) ||
    m.tracks.length > MAX_TRACKS ||
    m.blocked.length > MAX_BLOCKED
  )
    return bad('malformed', 'Bad track or blocklist size.');
  if (typeof m.seq !== 'number' || !Number.isInteger(m.seq) || m.seq < 0)
    return bad('malformed', 'Bad sequence number.');

  let valid = false;
  try {
    const key = await crypto.subtle.importKey(
      'raw',
      toBuf(b64urlDecode(pinnedPublicKey)),
      { name: 'Ed25519' },
      false,
      ['verify'],
    );
    valid = await crypto.subtle.verify(
      { name: 'Ed25519' },
      key,
      toBuf(b64urlDecode(input.signature)),
      toBuf(utf8(canonicalJson(m))),
    );
  } catch {
    return bad('bad-signature', 'Could not check the signature in this browser.');
  }
  if (!valid)
    return bad(
      'bad-signature',
      'The signature does not match: the manifest was altered or is not from this channel.',
    );

  const blocked = new Set<string>();
  for (const h of m.blocked)
    if (typeof h === 'string' && isSha256Hex(h.toLowerCase())) blocked.add(h.toLowerCase());

  const warnings: string[] = [];
  const tracks: CatalogTrack[] = [];
  const seen = new Set<string>();
  m.tracks.forEach((raw, i) => {
    const r = parseTrack(raw);
    if (!r.ok) return void warnings.push(`track #${i}: ${r.error}`);
    if (blocked.has(r.value.sha256))
      return void warnings.push(`track #${i}: hash is on the blocklist`);
    if (seen.has(r.value.infohash)) return void warnings.push(`track #${i}: duplicate infohash`);
    seen.add(r.value.infohash);
    tracks.push(toCatalogTrack(r.value));
  });

  const ch = m.channel;
  const manifest: Manifest = {
    v: MANIFEST_VERSION,
    channel: {
      name: text(ch.name, 80) ?? 'Unnamed channel',
      publicKey: pinnedPublicKey,
      description: optText(ch.description, 500),
      reportUrl:
        typeof ch.reportUrl === 'string' &&
        (isHttpUrl(ch.reportUrl) || /^mailto:[^\s]+$/.test(ch.reportUrl))
          ? ch.reportUrl
          : undefined,
    },
    seq: m.seq,
    updatedAt: typeof m.updatedAt === 'string' ? m.updatedAt.slice(0, 40) : '',
    tracks: [],
    blocked: [...blocked],
  };
  return ok({ manifest, tracks, blocked, warnings });
}
