// These packages ship no types. We declare only the small surface we use, with `unknown` where
// we don't care, instead of `any` (CLAUDE.md).

declare module 'webtorrent' {
  import { EventEmitter } from 'node:events';
  export interface TorrentFile {
    name: string;
    path: string;
    length: number;
    streamURL: string;
    arrayBuffer(opts?: { start?: number; end?: number }): Promise<ArrayBuffer>;
    select(priority?: number): void;
    deselect(): void;
  }
  export interface Wire {
    remoteAddress?: string;
    type?: string;
    downloaded: number;
    uploaded: number;
    downloadSpeed(): number;
    uploadSpeed(): number;
  }
  export interface Torrent extends EventEmitter {
    infoHash: string;
    name: string;
    length: number;
    pieceLength: number;
    pieces: Array<unknown>;
    files: TorrentFile[];
    wires: Wire[];
    numPeers: number;
    progress: number;
    downloaded: number;
    uploaded: number;
    received: number;
    done: boolean;
    ready: boolean;
    destroyed: boolean;
    bitfield: { get(i: number): boolean };
    torrentFile: Uint8Array;
    _webSeeds?: unknown;
    downloadSpeed: number;
    uploadSpeed: number;
    critical(start: number, end: number): void;
    select(start: number, end: number, priority?: number): void;
    deselect(start: number, end: number): void;
    addWebSeed(url: string): void;
    destroy(opts?: { destroyStore?: boolean }, cb?: (err?: Error | null) => void): void;
  }
  export interface ClientOptions {
    dht?: boolean | object;
    lsd?: boolean;
    natUpnp?: boolean;
    natPmp?: boolean;
    utp?: boolean;
    tracker?: boolean | object;
    webSeeds?: boolean;
    uploadLimit?: number;
    downloadLimit?: number;
    maxConns?: number;
    torrentPort?: number;
  }
  export interface AddOptions {
    path?: string;
    announce?: string[];
    urlList?: string[];
    store?: unknown;
    skipVerify?: boolean;
    bitfield?: unknown;
    deselect?: boolean;
    destroyStoreOnDestroy?: boolean;
    storeCacheSlots?: number;
    maxWebConns?: number;
    getAnnounceOpts?: () => object;
  }
  export default class WebTorrent extends EventEmitter {
    constructor(opts?: ClientOptions);
    torrents: Torrent[];
    destroyed: boolean;
    downloadSpeed: number;
    uploadSpeed: number;
    add(id: string | Uint8Array | object, opts?: AddOptions, cb?: (t: Torrent) => void): Torrent;
    seed(
      input: string | Uint8Array | string[],
      opts?: AddOptions & { name?: string; pieceLength?: number },
      cb?: (t: Torrent) => void,
    ): Torrent;
    get(id: string): Promise<Torrent | null>;
    remove(id: string | Torrent, opts?: object, cb?: (err?: Error | null) => void): Promise<void>;
    createServer(
      opts?: object,
      force?: 'node' | 'browser',
    ): {
      listen(port: number, cb?: () => void): void;
      close(cb?: () => void): void;
      destroy(cb?: () => void): void;
      address(): { port: number | string; address: string };
      pathname: string;
    };
    destroy(cb?: (err?: Error | null) => void): void;
  }
}

declare module 'create-torrent' {
  interface CreateOpts {
    name?: string;
    pieceLength?: number;
    announceList?: string[][];
    urlList?: string[];
    createdBy?: string;
    creationDate?: Date;
    private?: boolean;
  }
  export default function createTorrent(
    input: string | Uint8Array,
    opts: CreateOpts,
    cb: (err: Error | null, torrent: Uint8Array) => void,
  ): void;
}

declare module 'parse-torrent' {
  export interface ParsedTorrent {
    infoHash: string;
    name?: string;
    length?: number;
    pieceLength?: number;
    announce?: string[];
    urlList?: string[];
  }
  export default function parseTorrent(input: Uint8Array | string): Promise<ParsedTorrent>;
}

declare module 'bittorrent-tracker' {
  export class Server {
    constructor(opts?: {
      udp?: boolean;
      http?: boolean;
      ws?: boolean;
      stats?: boolean;
      trustProxy?: boolean;
      filter?: (infoHash: string, params: object, cb: (err?: Error | null) => void) => void;
    });
    on(
      event: 'error' | 'warning' | 'listening' | 'start' | 'complete' | 'update' | 'stop',
      cb: (...args: unknown[]) => void,
    ): this;
    listen(port: number, host?: string, cb?: () => void): void;
    close(cb?: () => void): void;
    http: { address(): { port: number } } | undefined;
    ws: { address(): { port: number } } | undefined;
    torrents: Record<string, unknown>;
  }
}

declare module 'memory-chunk-store' {
  const MemoryChunkStore: new (chunkLength: number, opts?: object) => object;
  export default MemoryChunkStore;
}
