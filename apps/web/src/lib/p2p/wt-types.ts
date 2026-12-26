/**
 * Minimal types for the WebTorrent browser bundle (it ships none). Only what we use; `unknown`
 * everywhere else instead of `any` (CLAUDE.md).
 */
export interface WtWire {
  type?: string;
  downloaded: number;
  uploaded: number;
  remoteAddress?: string;
  peerId?: string;
  downloadSpeed(): number;
  uploadSpeed(): number;
  on(event: 'close', cb: () => void): void;
}

export interface WtFile {
  name: string;
  length: number;
  streamURL: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface WtTorrent {
  infoHash: string;
  ready: boolean;
  done: boolean;
  destroyed: boolean;
  files: WtFile[];
  wires: WtWire[];
  pieces: unknown[];
  pieceLength: number;
  length: number;
  downloaded: number;
  uploaded: number;
  numPeers: number;
  progress: number;
  downloadSpeed: number;
  uploadSpeed: number;
  bitfield: { get(i: number): boolean };
  /** The .torrent bytes (available once metadata is known, e.g. after a magnet link resolves). */
  torrentFile?: Uint8Array;
  on(
    event: 'ready' | 'done' | 'error' | 'warning' | 'wire' | 'noPeers' | 'download' | 'upload',
    cb: (...a: never[]) => void,
  ): void;
  once(event: 'ready' | 'done' | 'error', cb: (...a: never[]) => void): void;
  off(event: string, cb: (...a: never[]) => void): void;
  /** Disconnect a peer by its id (WebTorrent then connects to a queued peer, if any). */
  removePeer?(id: string): void;
  critical(start: number, end: number): void;
  select(start: number, end: number, priority?: number): void;
  deselect(start: number, end: number): void;
}

export interface WtAddOptions {
  store?: unknown;
  announce?: string[];
  skipVerify?: boolean;
  deselect?: boolean;
  storeCacheSlots?: number;
  /** Extra BEP-19 web seeds, merged (deduplicated) with the .torrent's own url-list. */
  urlList?: string[];
}

export interface WtClient {
  torrents: WtTorrent[];
  uploadSpeed: number;
  downloadSpeed: number;
  destroyed: boolean;
  add(id: Uint8Array | string, opts?: WtAddOptions, cb?: (t: WtTorrent) => void): WtTorrent;
  seed(input: Uint8Array, opts?: WtAddOptions & { name?: string }): WtTorrent;
  get(id: string): Promise<WtTorrent | null>;
  remove(id: string | WtTorrent, opts?: object, cb?: (err?: Error | null) => void): Promise<void>;
  createServer(opts: { controller: ServiceWorkerRegistration }): unknown;
  throttleUpload(rate: number): void;
  destroy(cb?: () => void): void;
  on(event: 'error' | 'torrent', cb: (...a: never[]) => void): void;
}

export type WtConstructor = new (opts?: {
  tracker?: { rtcConfig?: RTCConfiguration };
  uploadLimit?: number;
  maxConns?: number;
}) => WtClient;
