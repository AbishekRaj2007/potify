import { describe, expect, it } from 'vitest';
import { coverReason } from './cover-reason';
import { MAX_COVER_BYTES, parseCover, parseTags, tagsFromFilename } from './tags';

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

// ---------- embedded cover art ----------
const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8,
]);
const JPG = Uint8Array.from([
  0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 9, 9, 9, 9,
]);

function id3WithPicture(img: Uint8Array, version = 3): Uint8Array {
  // APIC: [encoding][mime\0][picture type][description\0][image]
  const data = cat(
    Uint8Array.from([0]),
    enc.encode('image/png'),
    Uint8Array.from([0, 3]),
    enc.encode('Front'),
    Uint8Array.from([0]),
    img,
  );
  const frame = cat(
    enc.encode('APIC'),
    version === 4 ? ss(data.length) : u32be(data.length),
    Uint8Array.from([0, 0]),
    data,
  );
  return cat(
    enc.encode('ID3'),
    Uint8Array.from([version, 0, 0]),
    ss(frame.length),
    frame,
    new Uint8Array(16),
  );
}

describe('embedded cover art', () => {
  it('reads an MP3 APIC picture (v2.3 and v2.4)', () => {
    for (const v of [3, 4]) {
      const c = parseCover(id3WithPicture(PNG, v));
      expect(c?.mime).toBe('image/png');
      expect(Array.from(c?.data ?? [])).toEqual(Array.from(PNG));
    }
  });

  it('reads an M4A covr picture', () => {
    const item = (type: string, payload: Uint8Array) => {
      const dataBox = cat(
        u32be(16 + payload.length),
        enc.encode('data'),
        u32be(13),
        u32be(0),
        payload,
      );
      return cat(u32be(8 + dataBox.length), enc.encode(type), dataBox);
    };
    const box = (type: string, ...kids: Uint8Array[]) => {
      const body = cat(...kids);
      return cat(u32be(8 + body.length), enc.encode(type), body);
    };
    const ilst = box('ilst', item('covr', JPG));
    const meta = cat(u32be(12 + ilst.length), enc.encode('meta'), u32be(0), ilst);
    const file = cat(box('ftyp', enc.encode('M4A \0\0\0\0')), box('moov', box('udta', meta)));
    const c = parseCover(file);
    expect(c?.mime).toBe('image/jpeg');
    expect(c?.data.length).toBe(JPG.length);
  });

  it('reads a FLAC PICTURE block', () => {
    const mime = enc.encode('image/png');
    const pic = cat(
      u32be(3),
      u32be(mime.length),
      mime,
      u32be(0),
      u32be(1),
      u32be(1),
      u32be(24),
      u32be(0),
      u32be(PNG.length),
      PNG,
    );
    const block = cat(
      Uint8Array.from([
        0x80 | 6,
        (pic.length >>> 16) & 255,
        (pic.length >>> 8) & 255,
        pic.length & 255,
      ]),
      pic,
    );
    const c = parseCover(cat(enc.encode('fLaC'), block));
    expect(c?.mime).toBe('image/png');
    expect(c?.data.length).toBe(PNG.length);
  });

  it('never trusts the declared type: bytes that are not an image are not a cover', () => {
    expect(
      parseCover(id3WithPicture(enc.encode('<html><script>alert(1)</script></html>'))),
    ).toBeUndefined();
    expect(parseCover(id3WithPicture(new Uint8Array(40)))).toBeUndefined();
  });

  it('returns nothing for files without a picture, truncated tags, random bytes and oversize pictures', () => {
    expect(parseCover(id3([['TIT2', 'No art']]))).toBeUndefined();
    expect(parseCover(id3WithPicture(PNG).subarray(0, 30))).toBeUndefined();
    expect(parseCover(Uint8Array.from({ length: 5000 }, (_, i) => (i * 37) & 255))).toBeUndefined();
    const big = cat(PNG, new Uint8Array(MAX_COVER_BYTES));
    expect(parseCover(id3WithPicture(big))).toBeUndefined();
  });
});

describe('why a song has no cover', () => {
  it('found when the file holds a picture', () => {
    expect(coverReason(id3WithPicture(PNG))).toBe('found');
  });

  it('no-picture for a readable format with nothing inside', () => {
    const tagOnly = cat(enc.encode('ID3'), Uint8Array.from([3, 0, 0]), ss(10), new Uint8Array(32));
    expect(coverReason(tagOnly)).toBe('no-picture');
    expect(coverReason(cat(enc.encode('fLaC'), Uint8Array.from([0x80, 0, 0, 0])))).toBe(
      'no-picture',
    );
    expect(coverReason(Uint8Array.from([0xff, 0xfb, 0x90, 0x00, 1, 2, 3]))).toBe('no-picture');
  });

  it('unsupported-format for Ogg, WAV and unknown bytes', () => {
    expect(coverReason(enc.encode('OggS\0\u0002 more bytes'))).toBe('unsupported-format');
    expect(coverReason(enc.encode('RIFF....WAVEfmt '))).toBe('unsupported-format');
    expect(coverReason(new Uint8Array(0))).toBe('unsupported-format');
  });
});
