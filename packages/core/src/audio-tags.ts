/**
 * Read title / artist / album out of an audio file's own tags, with no dependency (rule 6: prefer the platform).
 * Supports MP3 (ID3v2.2/2.3/2.4), M4A/MP4 (iTunes atoms), FLAC and Ogg Vorbis/Opus (Vorbis comments).
 * The file is untrusted input: every read is bounds-checked and a malformed tag just yields fewer fields.
 */
export interface AudioTags {
  title?: string;
  artist?: string;
  album?: string;
}

const MAX_TEXT = 300;
const latin1 = new TextDecoder('latin1');
const utf8 = new TextDecoder('utf-8');

const clean = (s: string): string | undefined => {
  const t = s
    .split('\0')
    .map((x) => x.trim())
    .filter(Boolean)
    .join(', ')
    .slice(0, MAX_TEXT);
  return t || undefined;
};

const u32be = (b: Uint8Array, p: number): number =>
  ((b[p] ?? 0) * 0x1000000 + ((b[p + 1] ?? 0) << 16) + ((b[p + 2] ?? 0) << 8) + (b[p + 3] ?? 0)) >>>
  0;
const u32le = (b: Uint8Array, p: number): number =>
  ((b[p] ?? 0) + ((b[p + 1] ?? 0) << 8) + ((b[p + 2] ?? 0) << 16) + (b[p + 3] ?? 0) * 0x1000000) >>>
  0;
const synchsafe = (b: Uint8Array, p: number): number =>
  ((b[p] ?? 0) & 0x7f) * 0x200000 +
  (((b[p + 1] ?? 0) & 0x7f) << 14) +
  (((b[p + 2] ?? 0) & 0x7f) << 7) +
  ((b[p + 3] ?? 0) & 0x7f);
const ascii = (b: Uint8Array, p: number, n: number): string => latin1.decode(b.subarray(p, p + n));

// ---------- MP3: ID3v2 ----------
function id3Text(body: Uint8Array): string | undefined {
  const enc = body[0];
  let data = body.subarray(1);
  let label = 'latin1';
  if (enc === 1 || enc === 2) {
    label = enc === 2 ? 'utf-16be' : 'utf-16le';
    if (data[0] === 0xfe && data[1] === 0xff) {
      label = 'utf-16be';
      data = data.subarray(2);
    } else if (data[0] === 0xff && data[1] === 0xfe) {
      label = 'utf-16le';
      data = data.subarray(2);
    }
  } else if (enc === 3) label = 'utf-8';
  return clean(new TextDecoder(label).decode(data));
}

function readId3(b: Uint8Array): AudioTags | null {
  if (ascii(b, 0, 3) !== 'ID3') return null;
  const ver = b[3] ?? 0;
  if (ver < 2 || ver > 4) return null;
  const end = Math.min(b.length, 10 + synchsafe(b, 6));
  const idLen = ver === 2 ? 3 : 4;
  const hdrLen = ver === 2 ? 6 : 10;
  const wanted: Record<string, keyof AudioTags> =
    ver === 2
      ? { TT2: 'title', TP1: 'artist', TAL: 'album' }
      : { TIT2: 'title', TPE1: 'artist', TALB: 'album' };
  const out: AudioTags = {};
  let p = 10;
  while (p + hdrLen <= end) {
    const id = ascii(b, p, idLen);
    if (!/^[A-Z0-9]+$/.test(id)) break; // padding or garbage
    const size =
      ver === 2
        ? ((b[p + 3] ?? 0) << 16) + ((b[p + 4] ?? 0) << 8) + (b[p + 5] ?? 0)
        : ver === 4
          ? synchsafe(b, p + 4)
          : u32be(b, p + 4);
    const bodyStart = p + hdrLen;
    if (size <= 0 || bodyStart + size > end) break;
    const key = wanted[id];
    if (key && !out[key]) {
      const t = id3Text(b.subarray(bodyStart, bodyStart + size));
      if (t) out[key] = t;
    }
    p = bodyStart + size;
  }
  return out;
}

// ---------- M4A / MP4: iTunes atoms ----------
interface Box {
  type: string;
  start: number;
  end: number;
}
function* boxes(b: Uint8Array, start: number, end: number): Generator<Box> {
  let p = start;
  while (p + 8 <= end) {
    let size = u32be(b, p);
    let hdr = 8;
    if (size === 1) {
      size = u32be(b, p + 12); // low 32 bits of the 64-bit size; tag boxes are never this large
      hdr = 16;
    } else if (size === 0) size = end - p;
    if (size < hdr || p + size > end) return;
    yield { type: ascii(b, p + 4, 4), start: p + hdr, end: p + size };
    p += size;
  }
}
const child = (b: Uint8Array, parent: Box, type: string, skip = 0): Box | undefined => {
  for (const c of boxes(b, parent.start + skip, parent.end)) if (c.type === type) return c;
  return undefined;
};

function readMp4(b: Uint8Array): AudioTags | null {
  if (ascii(b, 4, 4) !== 'ftyp') return null;
  const top: Box = { type: '', start: 0, end: b.length };
  const moov = child(b, top, 'moov');
  const udta = moov && child(b, moov, 'udta');
  const meta = udta && child(b, udta, 'meta');
  const ilst = meta && child(b, meta, 'ilst', 4); // "meta" is a full box: skip its 4 bytes of version/flags
  if (!ilst) return {};
  const wanted: Record<string, keyof AudioTags> = {
    '©nam': 'title',
    '©ART': 'artist',
    aART: 'artist',
    '©alb': 'album',
  };
  const out: AudioTags = {};
  for (const item of boxes(b, ilst.start, ilst.end)) {
    const key = wanted[item.type];
    if (!key || (out[key] && item.type === 'aART')) continue;
    const data = child(b, item, 'data');
    if (!data) continue;
    const t = clean(utf8.decode(b.subarray(data.start + 8, data.end))); // 8 = type flags + locale
    if (t && !out[key]) out[key] = t;
  }
  return out;
}

// ---------- FLAC and Ogg: Vorbis comments ----------
function vorbisComments(b: Uint8Array, at: number): AudioTags {
  const out: AudioTags = {};
  let p = at;
  p += 4 + u32le(b, p); // vendor string
  const count = Math.min(u32le(b, p), 1000);
  p += 4;
  for (let i = 0; i < count && p + 4 <= b.length; i++) {
    const len = u32le(b, p);
    p += 4;
    if (p + len > b.length) break;
    const kv = utf8.decode(b.subarray(p, p + len));
    p += len;
    const eq = kv.indexOf('=');
    if (eq < 1) continue;
    const k = kv.slice(0, eq).toUpperCase();
    const v = clean(kv.slice(eq + 1));
    if (!v) continue;
    if (k === 'TITLE' && !out.title) out.title = v;
    else if (k === 'ARTIST' && !out.artist) out.artist = v;
    else if (k === 'ALBUM' && !out.album) out.album = v;
    else if (k === 'ALBUMARTIST' && !out.artist) out.artist = v;
  }
  return out;
}

function readFlac(b: Uint8Array): AudioTags | null {
  if (ascii(b, 0, 4) !== 'fLaC') return null;
  let p = 4;
  while (p + 4 <= b.length) {
    const head = b[p] ?? 0;
    const len = ((b[p + 1] ?? 0) << 16) + ((b[p + 2] ?? 0) << 8) + (b[p + 3] ?? 0);
    if ((head & 0x7f) === 4) return vorbisComments(b, p + 4);
    if (head & 0x80) break; // last metadata block
    p += 4 + len;
  }
  return {};
}

function indexOfBytes(b: Uint8Array, needle: number[], limit: number): number {
  const max = Math.min(b.length, limit) - needle.length;
  outer: for (let i = 0; i <= max; i++) {
    for (let j = 0; j < needle.length; j++) if (b[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

function readOgg(b: Uint8Array): AudioTags | null {
  if (ascii(b, 0, 4) !== 'OggS') return null;
  const limit = 256 * 1024;
  const opus = indexOfBytes(b, [...new TextEncoder().encode('OpusTags')], limit);
  if (opus >= 0) return vorbisComments(b, opus + 8);
  const vorbis = indexOfBytes(b, [0x03, ...new TextEncoder().encode('vorbis')], limit);
  if (vorbis >= 0) return vorbisComments(b, vorbis + 7);
  return {};
}

/** Title, artist and album from whatever tags the file carries; `{}` if none or the format is unknown. */
export function readAudioTags(bytes: Uint8Array): AudioTags {
  try {
    return readId3(bytes) ?? readMp4(bytes) ?? readFlac(bytes) ?? readOgg(bytes) ?? {};
  } catch {
    return {};
  }
}
