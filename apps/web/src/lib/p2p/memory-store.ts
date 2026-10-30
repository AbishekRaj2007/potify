/**
 * In-memory chunk store for IN-FLIGHT swarm downloads.
 *
 * WebTorrent's default browser store writes straight to OPFS. That would bypass CacheManager
 * (CLAUDE.md rule 4: every cache write goes through it) and its usage <= cap invariant. So the swarm
 * downloads into RAM (tracks are <= 30 MB), and only after SHA-256 verification does BrowserTrackCache
 * hand the bytes to CacheManager, which decides whether/what to evict before anything touches OPFS.
 *
 * Implements the abstract-chunk-store interface that WebTorrent expects.
 */
type Cb<T = void> = (err: Error | null, value?: T) => void;

export class MemoryChunkStore {
  private chunks: Array<Uint8Array | undefined> = [];
  private closed = false;
  readonly chunkLength: number;
  readonly lastChunkLength: number;
  readonly lastChunkIndex: number;

  constructor(chunkLength: number, opts: { length?: number } = {}) {
    this.chunkLength = Number(chunkLength);
    if (!this.chunkLength) throw new Error('First argument must be a chunk length');
    const length = Number(opts.length);
    if (length && Number.isFinite(length)) {
      this.lastChunkLength = length % this.chunkLength || this.chunkLength;
      this.lastChunkIndex = Math.ceil(length / this.chunkLength) - 1;
    } else {
      this.lastChunkLength = this.chunkLength;
      this.lastChunkIndex = Infinity;
    }
  }

  put(index: number, buf: Uint8Array, cb: Cb = () => undefined): void {
    if (this.closed) return queueMicrotask(() => cb(new Error('Storage is closed')));
    const isLast = index === this.lastChunkIndex;
    if (isLast && buf.length !== this.lastChunkLength)
      return queueMicrotask(() =>
        cb(new Error(`Last chunk length must be ${this.lastChunkLength}`)),
      );
    if (!isLast && buf.length !== this.chunkLength)
      return queueMicrotask(() => cb(new Error(`Chunk length must be ${this.chunkLength}`)));
    this.chunks[index] = buf.slice();
    queueMicrotask(() => cb(null));
  }

  get(
    index: number,
    opts: { offset?: number; length?: number } | Cb<Uint8Array>,
    cb?: Cb<Uint8Array>,
  ): void {
    const callback = (typeof opts === 'function' ? opts : cb) as Cb<Uint8Array>;
    const o = typeof opts === 'function' ? {} : opts;
    if (this.closed) return queueMicrotask(() => callback(new Error('Storage is closed')));
    const buf = this.chunks[index];
    if (!buf) return queueMicrotask(() => callback(new Error('Chunk not found')));
    const offset = o.offset ?? 0;
    const len = o.length ?? buf.length - offset;
    if (offset < 0 || offset + len > buf.length)
      return queueMicrotask(() => callback(new Error('Offset/length out of range')));
    queueMicrotask(() => callback(null, buf.subarray(offset, offset + len)));
  }

  close(cb: Cb = () => undefined): void {
    this.closed = true;
    queueMicrotask(() => cb(null));
  }

  destroy(cb: Cb = () => undefined): void {
    this.chunks = [];
    this.closed = true;
    queueMicrotask(() => cb(null));
  }
}
