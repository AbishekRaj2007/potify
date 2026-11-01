import { describe, expect, it } from 'vitest';
import { parseTags, tagsFromFilename } from './tags';

const enc = new TextEncoder();
const cat = (...p: Uint8Array[]) => {
  const out = new Uint8Array(p.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of p) {
    out.set(x, o);
    o += x.length;
  }
  return out;
};
const u32be = (n: number) =>
  Uint8Array.from([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
const u32le = (n: number) =>
  Uint8Array.from([n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]);
const ss = (n: number) =>
  Uint8Array.from([(n >>> 21) & 127, (n >>> 14) & 127, (n >>> 7) & 127, n & 127]);

function id3(frames: Array<[string, string]>, version = 3): Uint8Array {
  const body = cat(
    ...frames.map(([id, text]) => {
      const data = cat(Uint8Array.from([3]), enc.encode(text)); // encoding 3 = UTF-8
      return cat(
        enc.encode(id),
        version === 4 ? ss(data.length) : u32be(data.length),
        Uint8Array.from([0, 0]),
        data,
      );
    }),
  );
  return cat(
    enc.encode('ID3'),
    Uint8Array.from([version, 0, 0]),
    ss(body.length),
    body,
    new Uint8Array(32),
  );
}

describe('ID3v2 (MP3)', () => {
  it('reads title/artist/album in v2.3 and v2.4, incl. non-ASCII', () => {
    for (const v of [3, 4]) {
      expect(
        parseTags(
          id3(
            [
              ['TIT2', 'Café Song'],
              ['TPE1', 'Zoë'],
              ['TALB', 'Álbum'],
            ],
            v,
          ),
        ),
      ).toEqual({ title: 'Café Song', artist: 'Zoë', album: 'Álbum' });
    }
  });
  it('handles UTF-16 text and ignores padding / unknown frames', () => {
    const utf16 = cat(
      Uint8Array.from([1, 0xff, 0xfe]),
      Uint8Array.from([...'Hi'].flatMap((c) => [c.charCodeAt(0), 0])),
    );
    const frame = (id: string, data: Uint8Array) =>
      cat(enc.encode(id), u32be(data.length), Uint8Array.from([0, 0]), data);
    const body = cat(frame('APIC', Uint8Array.from([1, 2, 3])), frame('TIT2', utf16));
    const tag = cat(
      enc.encode('ID3'),
      Uint8Array.from([3, 0, 0]),
      ss(body.length + 20),
      body,
      new Uint8Array(20),
    );
    expect(parseTags(tag).title).toBe('Hi');
  });
  it('cannot be crashed or fooled by truncated / hostile tags', () => {
    const good = id3([['TIT2', 'Whole title']]);
    for (let n = 0; n < good.length; n += 3)
      expect(() => parseTags(good.subarray(0, n))).not.toThrow();
    const lying = id3([['TIT2', 'x']]);
    new DataView(lying.buffer).setUint32(10 + 4, 0xfffffff0); // frame size far past the end
    expect(parseTags(lying)).toEqual({});
    expect(parseTags(Uint8Array.from({ length: 500 }, (_, i) => (i * 37) % 256))).toEqual({});
  });
});

describe('MP4 / M4A', () => {
  const box = (type: string, ...body: Uint8Array[]) => {
    const b = cat(...body);
    // Box types are 4 raw bytes (the copyright sign is the single byte 0xA9, not UTF-8).
    return cat(
      u32be(8 + b.length),
      Uint8Array.from(type, (c) => c.charCodeAt(0)),
      b,
    );
  };
  const item = (type: string, text: string) =>
    box(type, box('data', u32be(1), u32be(0), enc.encode(text)));
  const meta = (...items: Uint8Array[]) =>
    box('moov', box('udta', box('meta', u32be(0), box('ilst', ...items))));
  const ftyp = box('ftyp', enc.encode('M4A '), u32be(0));

  it('reads the ilst atoms whether moov is at the start or only in the tail', () => {
    const m = meta(item('©nam', 'Tune'), item('©ART', 'Band'), item('©alb', 'Record'));
    expect(parseTags(cat(ftyp, m))).toEqual({ title: 'Tune', artist: 'Band', album: 'Record' });
    expect(parseTags(cat(ftyp, new Uint8Array(100)), cat(new Uint8Array(7), m)).title).toBe('Tune'); // moov after the media, found in the tail chunk
  });
  it('survives garbage', () => {
    expect(() =>
      parseTags(
        cat(
          ftyp,
          Uint8Array.from({ length: 300 }, (_, i) => (i * 91) % 256),
        ),
      ),
    ).not.toThrow();
  });
});

describe('Vorbis comments (FLAC, Ogg)', () => {
  const comments = (entries: string[]) =>
    cat(
      u32le(3),
      enc.encode('abc'),
      u32le(entries.length),
      ...entries.flatMap((e) => [u32le(enc.encode(e).length), enc.encode(e)]),
    );
  it('reads FLAC', () => {
    const block = comments(['title=Flac Song', 'ARTIST=Flac Band', 'Album=Disc']);
    const flac = cat(
      enc.encode('fLaC'),
      Uint8Array.from([0, 0, 0, 4]),
      new Uint8Array(4),
      Uint8Array.from([
        0x84,
        (block.length >> 16) & 255,
        (block.length >> 8) & 255,
        block.length & 255,
      ]),
      block,
    );
    expect(parseTags(flac)).toEqual({ title: 'Flac Song', artist: 'Flac Band', album: 'Disc' });
  });
  it('reads Opus and Vorbis in Ogg', () => {
    const opus = cat(
      enc.encode('OggS'),
      new Uint8Array(24),
      enc.encode('OpusTags'),
      comments(['TITLE=Opus Song']),
    );
    expect(parseTags(opus).title).toBe('Opus Song');
    const vorbis = cat(
      enc.encode('OggS'),
      new Uint8Array(24),
      Uint8Array.from([3]),
      enc.encode('vorbis'),
      comments(['ARTIST=V Band']),
    );
    expect(parseTags(vorbis).artist).toBe('V Band');
  });
});

describe('tagsFromFilename', () => {
  it('splits "Artist - Title" and ignores track numbers', () => {
    expect(tagsFromFilename('Some Band - A Song.mp3')).toEqual({
      artist: 'Some Band',
      title: 'A Song',
    });
    expect(tagsFromFilename('01 - Opening.flac')).toEqual({ title: 'Opening' });
    expect(tagsFromFilename('album/03. Third_Track.m4a')).toEqual({ title: 'Third Track' });
    expect(tagsFromFilename('plain.wav')).toEqual({ title: 'plain' });
  });
});
