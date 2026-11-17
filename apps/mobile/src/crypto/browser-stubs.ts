/**
 * trystero (Nearby's peer finder) believes it runs in a browser because React Native defines `window`, so it calls
 * a few browser-only globals. These stand-ins keep it working; each is a no-op or a faithful minimal version:
 *  - `addEventListener` / `removeEventListener` on the global: trystero listens for "online"/"offline" to pause
 *    relay reconnection. A phone gets no such events, so reconnection simply keeps its own timer.
 *  - `TextDecoder` for UTF-8, only if the engine lacks one.
 */
export function installBrowserStubs(target: Record<string, unknown> = globalThis as never): void {
  if (typeof target.addEventListener !== 'function') target.addEventListener = () => undefined;
  if (typeof target.removeEventListener !== 'function')
    target.removeEventListener = () => undefined;
  if (typeof target.TextDecoder !== 'function') target.TextDecoder = Utf8Decoder;
}

/** UTF-8 only, replacement character for invalid bytes (what `new TextDecoder()` does by default). */
export class Utf8Decoder {
  readonly encoding = 'utf-8';
  decode(input?: ArrayBuffer | ArrayBufferView): string {
    if (!input) return '';
    const b =
      input instanceof ArrayBuffer
        ? new Uint8Array(input)
        : new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    let out = '';
    for (let i = 0; i < b.length;) {
      const c = b[i] ?? 0;
      const need = c < 0x80 ? 0 : c >= 0xf0 && c < 0xf8 ? 3 : c >= 0xe0 ? 2 : c >= 0xc0 ? 1 : -1;
      if (need === 0) {
        out += String.fromCharCode(c);
        i += 1;
        continue;
      }
      if (need < 0) {
        out += '\ufffd';
        i += 1;
        continue;
      }
      // Read the continuation bytes; on a missing or bad one, the lead plus the good ones so far become ONE
      // replacement character (the WHATWG "maximal subpart" rule TextDecoder follows).
      let cp = c & (0xff >> (need + 2));
      let good = 0;
      while (good < need) {
        const n = b[i + 1 + good];
        if (n === undefined || (n & 0xc0) !== 0x80) break;
        cp = (cp << 6) | (n & 0x3f);
        good++;
      }
      if (good < need || cp > 0x10ffff) {
        out += '\ufffd';
        i += 1 + good;
        continue;
      }
      out += String.fromCodePoint(cp);
      i += need + 1;
    }
    return out;
  }
}
