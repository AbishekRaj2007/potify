import { describe, expect, it } from 'vitest';
import { readAudioTags } from './audio-tags';

const enc = new TextEncoder();
const cat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};
const be32 = (n: number) =>
  new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
const le32 = (n: number) =>
  new Uint8Array([n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]);
const synch = (n: number) =>
  new Uint8Array([(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127]);

// ---- fixtures ----
const id3Frame = (id: string, enc0: number, text: Uint8Array, v24 = false) => {
  const body = cat(new Uint8Array([enc0]), text);
  return cat(enc.encode(id), v24 ? synch(body.length) : be32(body.length), new Uint8Array(2), body);
};
const id3 = (frames: Uint8Array, ver: number) =>
  cat(
    enc.encode('ID3'),
    new Uint8Array([ver, 0, 0]),
    synch(frames.length),
    frames,
    new Uint8Array(20),
  );

const box = (type: string, ...content: Uint8Array[]) => {
  const body = cat(...content);
  return cat(be32(8 + body.length), new Uint8Array([...type].map((c) => c.charCodeAt(0))), body);
};
const item = (type: string, text: string) =>
  box(type, box('data', be32(1), be32(0), enc.encode(text)));

const vorbis = (pairs: string[]) =>
  cat(
    le32(3),
    enc.encode('lib'),
    le32(pairs.length),
    ...pairs.flatMap((p) => [le32(enc.encode(p).length), enc.encode(p)]),
  );

describe('readAudioTags', () => {
  it('reads ID3v2.3 text (latin1 and UTF-16)', () => {
    const utf16 = (s: string) => {
      const u = new Uint8Array(2 + s.length * 2);
      u.set([0xff, 0xfe]);
      for (let i = 0; i < s.length; i++) {
        u[2 + i * 2] = s.charCodeAt(i) & 255;
        u[3 + i * 2] = s.charCodeAt(i) >> 8;
      }
      return u;
    };
    const tags = readAudioTags(
      id3(
        cat(
          id3Frame('TIT2', 0, enc.encode('Song One')),
          id3Frame('TPE1', 1, utf16('The Band')),
          id3Frame('TALB', 0, enc.encode('First')),
        ),
        3,
      ),
    );
    expect(tags).toEqual({ title: 'Song One', artist: 'The Band', album: 'First' });
  });

  it('reads ID3v2.4 UTF-8 with synchsafe frame sizes', () => {
    const tags = readAudioTags(
      id3(
        cat(
          id3Frame('TIT2', 3, enc.encode('Café'), true),
          id3Frame('TPE1', 3, enc.encode('Zoë'), true),
        ),
        4,
      ),
    );
    expect(tags).toEqual({ title: 'Café', artist: 'Zoë' });
  });

  it('reads M4A iTunes atoms', () => {
    const file = cat(
      box('ftyp', enc.encode('M4A '), be32(0)),
      box(
        'moov',
        box(
          'udta',
          box(
            'meta',
            be32(0),
            box('ilst', item('©nam', 'Track'), item('©ART', 'Singer'), item('©alb', 'Record')),
          ),
        ),
      ),
    );
    expect(readAudioTags(file)).toEqual({ title: 'Track', artist: 'Singer', album: 'Record' });
  });

  it('reads FLAC Vorbis comments', () => {
    const body = vorbis(['TITLE=Lossless', 'artist=Someone', 'ALBUM=Disc']);
    const file = cat(
      enc.encode('fLaC'),
      new Uint8Array([
        0x84,
        (body.length >> 16) & 255,
        (body.length >> 8) & 255,
        body.length & 255,
      ]),
      body,
    );
    expect(readAudioTags(file)).toEqual({ title: 'Lossless', artist: 'Someone', album: 'Disc' });
  });

  it('reads Ogg Opus tags', () => {
    const file = cat(
      enc.encode('OggS'),
      new Uint8Array(23),
      enc.encode('OpusTags'),
      vorbis(['TITLE=Opus Song', 'ARTIST=Voice']),
    );
    expect(readAudioTags(file)).toEqual({ title: 'Opus Song', artist: 'Voice' });
  });

  it('never throws on junk, truncated or lying files', () => {
    expect(readAudioTags(new Uint8Array(0))).toEqual({});
    expect(readAudioTags(enc.encode('not audio at all'))).toEqual({});
    expect(
      readAudioTags(
        cat(enc.encode('ID3'), new Uint8Array([3, 0, 0]), synch(9999), enc.encode('TIT2')),
      ),
    ).toEqual({});
    expect(
      readAudioTags(cat(box('ftyp', enc.encode('M4A ')), be32(0xffffffff), enc.encode('moov'))),
    ).toEqual({});
    const huge = cat(enc.encode('fLaC'), new Uint8Array([4, 255, 255, 255]), le32(0xffffffff));
    expect(readAudioTags(huge)).toEqual({});
  });

  it('caps very long text', () => {
    const t = readAudioTags(id3(id3Frame('TIT2', 0, enc.encode('x'.repeat(5000))), 3));
    expect(t.title?.length).toBe(300);
  });
});
