/**
 * Minimal audio tag reader: title / artist / album from the start (and, for MP4, possibly the end) of a file.
 * No dependency: it understands ID3v2 (MP3), MP4/M4A atoms, and Vorbis comments (FLAC, Ogg Vorbis, Opus).
 * Input is untrusted: every length is bounds-checked and nothing here can throw on malformed data.
 */
export interface Tags {
  title?: string;
  artist?: string;
  album?: string;
}

import { cleanText } from './licenses';

const MAX_TAG_BYTES = 2 * 1024 * 1024;
const clean = (s: string): string | undefined => {
  const t = cleanText(s); // strips control characters (untrusted text) and collapses whitespace
  return t ? t.slice(0, 200) : undefined;
};
const ascii = (b: Uint8Array, at: number, n: number) =>
  String.fromCharCode(...b.subarray(at, at + n));
const u32be = (b: Uint8Array, at: number) =>
  (((b[at] ?? 0) << 24) | ((b[at + 1] ?? 0) << 16) | ((b[at + 2] ?? 0) << 8) | (b[at + 3] ?? 0)) >>>
  0;
const u32le = (b: Uint8Array, at: number) =>
  (((b[at + 3] ?? 0) << 24) | ((b[at + 2] ?? 0) << 16) | ((b[at + 1] ?? 0) << 8) | (b[at] ?? 0)) >>>
  0;
const syncsafe = (b: Uint8Array, at: number) =>
  (((b[at] ?? 0) & 0x7f) << 21) |
  (((b[at + 1] ?? 0) & 0x7f) << 14) |
  (((b[at + 2] ?? 0) & 0x7f) << 7) |
  ((b[at + 3] ?? 0) & 0x7f);
const utf8 = (b: Uint8Array) => new TextDecoder('utf-8', { fatal: false }).decode(b);

// ---------- ID3v2 ----------
function id3Text(frame: Uint8Array): string | undefined {
  const enc = frame[0] ?? 0;
  const body = frame.subarray(1);
  let text: string;
  if (enc === 0) text = new TextDecoder('latin1').decode(body);
  else if (enc === 1) {
    const le = !(body[0] === 0xfe && body[1] === 0xff);
    const skip =
      (body[0] === 0xff && body[1] === 0xfe) || (body[0] === 0xfe && body[1] === 0xff) ? 2 : 0;
    text = new TextDecoder(le ? 'utf-16le' : 'utf-16be').decode(body.subarray(skip));
  } else if (enc === 2) text = new TextDecoder('utf-16be').decode(body);
  else text = utf8(body);
  return clean(text.split('\u0000')[0] ?? '');
}

function parseId3(b: Uint8Array): Tags {
  const out: Tags = {};
  if (b.length < 10 || ascii(b, 0, 3) !== 'ID3') return out;
  const major = b[3] ?? 3;
  const end = Math.min(b.length, 10 + syncsafe(b, 6), MAX_TAG_BYTES);
  let at = 10;
  if (((b[5] ?? 0) & 0x40) !== 0 && major >= 3)
    at += major === 4 ? syncsafe(b, at) : u32be(b, at) + 4; // skip an extended header
  const idLen = major === 2 ? 3 : 4;
  const hdr = major === 2 ? 6 : 10;
  while (at + hdr <= end) {
    const id = ascii(b, at, idLen);
    if (!/^[A-Z0-9]+$/.test(id)) break; // padding
    const size =
      major === 2
        ? ((b[at + 3] ?? 0) << 16) | ((b[at + 4] ?? 0) << 8) | (b[at + 5] ?? 0)
        : major === 4
          ? syncsafe(b, at + 4)
          : u32be(b, at + 4);
    if (size <= 0 || at + hdr + size > end) break;
    const frame = b.subarray(at + hdr, at + hdr + size);
    if (id === 'TIT2' || id === 'TT2') out.title ??= id3Text(frame);
    else if (id === 'TPE1' || id === 'TP1') out.artist ??= id3Text(frame);
    else if (id === 'TALB' || id === 'TAL') out.album ??= id3Text(frame);
    at += hdr + size;
  }
  return out;
}

// ---------- MP4 / M4A ----------
const CONTAINERS = new Set(['moov', 'udta', 'ilst']);
function walkMp4(b: Uint8Array, start: number, end: number, out: Tags, depth: number): void {
  let at = start;
  while (at + 8 <= end && depth < 6) {
    let size = u32be(b, at);
    const type = ascii(b, at + 4, 4);
    let header = 8;
    if (size === 1) {
      size = u32be(b, at + 12); // 64-bit size: the high half is ignored (tags are never that big)
      header = 16;
    }
    if (size < header || at + size > end) return;
    const body = at + header;
    if (type === 'meta')
      walkMp4(b, body + 4, at + size, out, depth + 1); // `meta` has 4 bytes of version/flags first
    else if (CONTAINERS.has(type)) walkMp4(b, body, at + size, out, depth + 1);
    else if (type === '©nam' || type === '©ART' || type === 'aART' || type === '©alb') {
      // item -> `data` box: [size][data][type 4][locale 4][text...]
      if (ascii(b, body + 4, 4) === 'data') {
        const text = clean(utf8(b.subarray(body + 16, at + size)));
        if (type === '©nam') out.title ??= text;
        else if (type === '©alb') out.album ??= text;
        else if (type === '©ART') out.artist ??= text;
        else out.artist ??= text;
      }
    }
    at += size;
  }
}

function parseMp4(...chunks: Uint8Array[]): Tags {
  const out: Tags = {};
  for (const c of chunks) {
    if (c.length >= 12) {
      // the file's own top level starts at 0 for the head chunk; a tail chunk may start mid-box, so also search for moov
      walkMp4(c, 0, c.length, out, 0);
      if (!out.title) {
        const i = indexOf(c, [0x6d, 0x6f, 0x6f, 0x76]); // "moov"
        if (i >= 4) walkMp4(c, i - 4, c.length, out, 0);
      }
    }
  }
  return out;
}

function indexOf(b: Uint8Array, pat: number[]): number {
  outer: for (let i = 0; i + pat.length <= b.length; i++) {
    for (let j = 0; j < pat.length; j++) if (b[i + j] !== pat[j]) continue outer;
    return i;
  }
  return -1;
}

// ---------- Vorbis comments (FLAC, Ogg Vorbis, Opus) ----------
function parseVorbisComment(b: Uint8Array, at: number): Tags {
  const out: Tags = {};
  if (at + 8 > b.length) return out;
  let p = at + 4 + u32le(b, at); // skip the vendor string
  const count = Math.min(u32le(b, p), 200);
  p += 4;
  for (let i = 0; i < count && p + 4 <= b.length; i++) {
    const len = u32le(b, p);
    p += 4;
    if (len > 65536 || p + len > b.length) break;
    const entry = utf8(b.subarray(p, p + len));
    p += len;
    const eq = entry.indexOf('=');
    if (eq < 0) continue;
    const key = entry.slice(0, eq).toUpperCase();
    const val = clean(entry.slice(eq + 1));
    if (key === 'TITLE') out.title ??= val;
    else if (key === 'ARTIST') out.artist ??= val;
    else if (key === 'ALBUM') out.album ??= val;
  }
  return out;
}

function parseFlac(b: Uint8Array): Tags {
  let at = 4;
  while (at + 4 <= b.length) {
    const header = b[at] ?? 0;
    const len = ((b[at + 1] ?? 0) << 16) | ((b[at + 2] ?? 0) << 8) | (b[at + 3] ?? 0);
    if ((header & 0x7f) === 4) return parseVorbisComment(b, at + 4);
    if (header & 0x80) break;
    at += 4 + len;
  }
  return {};
}

function parseOgg(b: Uint8Array): Tags {
  const opus = indexOf(b, [0x4f, 0x70, 0x75, 0x73, 0x54, 0x61, 0x67, 0x73]); // "OpusTags"
  if (opus >= 0) return parseVorbisComment(b, opus + 8);
  const vorbis = indexOf(b, [0x03, 0x76, 0x6f, 0x72, 0x62, 0x69, 0x73]); // 0x03 "vorbis"
  return vorbis >= 0 ? parseVorbisComment(b, vorbis + 7) : {};
}

/** Tags from a file's first bytes (`head`) and, for MP4 whose index sits at the end, its last bytes (`tail`). */
export function parseTags(head: Uint8Array, tail?: Uint8Array): Tags {
  try {
    if (ascii(head, 0, 3) === 'ID3') return parseId3(head);
    if (ascii(head, 4, 4) === 'ftyp') return parseMp4(head, ...(tail ? [tail] : []));
    if (ascii(head, 0, 4) === 'fLaC') return parseFlac(head);
    if (ascii(head, 0, 4) === 'OggS') return parseOgg(head);
  } catch {
    // malformed data: fall through to "no tags"
  }
  return {};
}

/** "Artist - Title.mp3", "01 - Title.mp3", "01. Title.mp3" or just the file name. */
export function tagsFromFilename(name: string): Tags {
  const base = (name.split('/').pop() ?? name)
    .replace(/\.[A-Za-z0-9]{2,5}$/, '')
    .replace(/_/g, ' ');
  const dash = base.split(' - ');
  if (dash.length >= 2) {
    const first = dash[0] ?? '';
    // "01 - Title" is a track number, not an artist
    if (/^\d{1,3}$/.test(first.trim())) return { title: clean(dash.slice(1).join(' - ')) };
    return { artist: clean(first), title: clean(dash.slice(1).join(' - ')) };
  }
  return { title: clean(base.replace(/^\d{1,3}[.)\s]+\s*/, '')) ?? clean(base) };
}

export const MAX_TAG_READ_BYTES = MAX_TAG_BYTES;

// ---------- Embedded cover art ----------
export interface CoverArt {
  mime: 'image/jpeg' | 'image/png' | 'image/webp';
  data: Uint8Array;
}
/** Bigger pictures are ignored: they would not fit the tag read window anyway, and a thumbnail is all we keep. */
export const MAX_COVER_BYTES = 3 * 1024 * 1024;

/** What the bytes really are, by their first bytes (the tag's own "mime type" field is never trusted). */
function sniffImage(b: Uint8Array, at = 0): CoverArt['mime'] | null {
  if (b[at] === 0xff && b[at + 1] === 0xd8 && b[at + 2] === 0xff) return 'image/jpeg';
  if (b[at] === 0x89 && ascii(b, at + 1, 3) === 'PNG') return 'image/png';
  if (ascii(b, at, 4) === 'RIFF' && ascii(b, at + 8, 4) === 'WEBP') return 'image/webp';
  return null;
}

/** The first image inside `b`, looking for its signature within `window` bytes (so a description field can precede it). */
function imageIn(b: Uint8Array, window = 600): CoverArt | undefined {
  const limit = Math.min(window, b.length - 4);
  for (let i = 0; i < limit; i++) {
    const mime = sniffImage(b, i);
    if (mime) {
      const data = b.subarray(i);
      return data.length <= MAX_COVER_BYTES ? { mime, data } : undefined;
    }
  }
  return undefined;
}

function coverId3(b: Uint8Array): CoverArt | undefined {
  if (b.length < 10 || ascii(b, 0, 3) !== 'ID3') return undefined;
  const major = b[3] ?? 3;
  const end = Math.min(b.length, 10 + syncsafe(b, 6), MAX_TAG_BYTES);
  let at = 10;
  if (((b[5] ?? 0) & 0x40) !== 0 && major >= 3)
    at += major === 4 ? syncsafe(b, at) : u32be(b, at) + 4;
  const idLen = major === 2 ? 3 : 4;
  const hdr = major === 2 ? 6 : 10;
  while (at + hdr <= end) {
    const id = ascii(b, at, idLen);
    if (!/^[A-Z0-9]+$/.test(id)) break;
    const size =
      major === 2
        ? ((b[at + 3] ?? 0) << 16) | ((b[at + 4] ?? 0) << 8) | (b[at + 5] ?? 0)
        : major === 4
          ? syncsafe(b, at + 4)
          : u32be(b, at + 4);
    if (size <= 0 || at + hdr + size > end) break;
    if (id === 'APIC' || id === 'PIC') return imageIn(b.subarray(at + hdr, at + hdr + size));
    at += hdr + size;
  }
  return undefined;
}

function findCovr(b: Uint8Array, start: number, end: number, depth: number): CoverArt | undefined {
  let at = start;
  while (at + 8 <= end && depth < 6) {
    let size = u32be(b, at);
    const type = ascii(b, at + 4, 4);
    let header = 8;
    if (size === 1) {
      size = u32be(b, at + 12);
      header = 16;
    }
    if (size < header || at + size > end) return undefined;
    const body = at + header;
    if (type === 'meta') {
      const r = findCovr(b, body + 4, at + size, depth + 1);
      if (r) return r;
    } else if (CONTAINERS.has(type)) {
      const r = findCovr(b, body, at + size, depth + 1);
      if (r) return r;
    } else if (type === 'covr' && ascii(b, body + 4, 4) === 'data') {
      // item -> `data` box: [size][data][flags 4][locale 4][image bytes...]
      const data = b.subarray(body + 16, at + size);
      const mime = sniffImage(data);
      if (mime && data.length <= MAX_COVER_BYTES) return { mime, data };
    }
    at += size;
  }
  return undefined;
}

function coverMp4(...chunks: Uint8Array[]): CoverArt | undefined {
  for (const c of chunks) {
    if (c.length < 12) continue;
    const direct = findCovr(c, 0, c.length, 0);
    if (direct) return direct;
    const i = indexOf(c, [0x6d, 0x6f, 0x6f, 0x76]); // "moov": a tail chunk may start mid-box
    if (i >= 4) {
      const r = findCovr(c, i - 4, c.length, 0);
      if (r) return r;
    }
  }
  return undefined;
}

function coverFlac(b: Uint8Array): CoverArt | undefined {
  let at = 4;
  while (at + 4 <= b.length) {
    const header = b[at] ?? 0;
    const len = ((b[at + 1] ?? 0) << 16) | ((b[at + 2] ?? 0) << 8) | (b[at + 3] ?? 0);
    if ((header & 0x7f) === 6) {
      // PICTURE: [type 4][mimeLen 4][mime][descLen 4][desc][w 4][h 4][depth 4][colors 4][dataLen 4][data]
      let p = at + 4 + 4;
      p += 4 + u32be(b, p); // mime
      p += 4 + u32be(b, p); // description
      p += 16; // width, height, depth, colours
      const n = u32be(b, p);
      p += 4;
      const data = b.subarray(p, Math.min(p + n, at + 4 + len));
      const mime = sniffImage(data);
      if (mime && data.length <= MAX_COVER_BYTES) return { mime, data };
    }
    if (header & 0x80) break;
    at += 4 + len;
  }
  return undefined;
}

/**
 * The cover picture embedded in an audio file (ID3 `APIC` in MP3, `covr` in M4A, a PICTURE block in FLAC), or undefined.
 * Same input and same rules as `parseTags`: untrusted bytes, every length bounds-checked, nothing here throws. The bytes
 * are only returned if they really start like a JPEG, PNG or WebP. (Ogg/Opus covers span several Ogg pages and are not read.)
 */
export function parseCover(head: Uint8Array, tail?: Uint8Array): CoverArt | undefined {
  try {
    if (ascii(head, 0, 3) === 'ID3') return coverId3(head);
    if (ascii(head, 4, 4) === 'ftyp') return coverMp4(head, ...(tail ? [tail] : []));
    if (ascii(head, 0, 4) === 'fLaC') return coverFlac(head);
  } catch {
    // malformed data: no cover
  }
  return undefined;
}
