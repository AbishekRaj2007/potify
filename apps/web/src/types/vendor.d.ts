// These packages ship no types; we declare only what the Publish tool uses.
declare module 'create-torrent' {
  const createTorrent: (
    input: Uint8Array,
    opts: object,
    cb: (err: Error | null, torrent: Uint8Array) => void,
  ) => void;
  export default createTorrent;
}
declare module 'parse-torrent' {
  const parseTorrent: (input: Uint8Array) => Promise<{ infoHash: string; name?: string }>;
  export default parseTorrent;
}
