/**
 * Spike C: a custom WebTorrent chunk store backed by a cached file (a Blob from OPFS/IndexedDB).
 *
 * Used to SEED a track straight from the cache after a reload without copying it into RAM:
 * reads slice the Blob lazily. It is read-only: pieces are marked verified up-front
 * (skipVerify, because CacheManager's SHA-256 check already vouched for the bytes) so `put` is never needed.
 *
 * WebTorrent instantiates the store class itself (`new Store(pieceLength, opts)`), so we hand it a
 * class bound to one Blob via `blobChunkStoreFor(blob)`.
 */
type Cb<T = void> = (err: Error | null, value?: T) => void;

export function blobChunkStoreFor(blob: Blob) {
  return class BlobChunkStore {
    readonly chunkLength: number;
    constructor(chunkLength: number) {
      this.chunkLength = Number(chunkLength);
    }
    put(_index: number, _buf: Uint8Array, cb: Cb = () => undefined): void {
      queueMicrotask(() => cb(null)); // already verified + immutable; nothing to write
    }
    get(
      index: number,
      opts: { offset?: number; length?: number } | Cb<Uint8Array>,
      cb?: Cb<Uint8Array>,
    ): void {
      const callback = (typeof opts === 'function' ? opts : cb) as Cb<Uint8Array>;
      const o = typeof opts === 'function' ? {} : opts;
      const start = index * this.chunkLength + (o.offset ?? 0);
      const end =
        o.length != null ? start + o.length : Math.min(blob.size, (index + 1) * this.chunkLength);
      if (start < 0 || start > blob.size || end > blob.size)
        return queueMicrotask(() => callback(new Error('Chunk not found')));
      blob
        .slice(start, end)
        .arrayBuffer()
        .then(
          (ab) => callback(null, new Uint8Array(ab)),
          (e: unknown) => callback(e instanceof Error ? e : new Error('read failed')),
        );
    }
    close(cb: Cb = () => undefined): void {
      queueMicrotask(() => cb(null));
    }
    destroy(cb: Cb = () => undefined): void {
      queueMicrotask(() => cb(null));
    }
  };
}
