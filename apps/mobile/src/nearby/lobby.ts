import {
  LobbyNode,
  lobbyRoomId,
  roomIdFromAddress,
  type CatalogTrack,
  type JoinedRoom,
} from '@swarmplay/core';
import { BUILTIN_CHANNEL } from '../config';
import { useCatalog } from '../state/catalog-store';
import { useNearby } from '../state/nearby-store';
import { useOffline } from '../state/offline-store';
import { kv } from '../storage/kv';
import { getPublicIPv4 } from './address';
import { deriveNearby, ingestNearby, type NearbyChannel } from './catalogs';
import { joinLobbyRtc, RtcSeeder } from './rtc';

/**
 * The Nearby lobby on the phone (the web's lib/lobby/lobby.ts, Nostr + WebRTC path only): join a room named after a
 * hash of this network's public address, trade signed catalogs with whoever else is in it, and offer the songs
 * on this phone to them. Catalogs heard here are kept (verified) so the list survives a restart; songs can only be
 * fetched while someone who has them is connected.
 */
const KEYS = { channels: 'nearby:channels', ignored: 'nearby:ignored' } as const;

let channels: NearbyChannel[] = [];
let ignored = new Set<string>();
let room: JoinedRoom | null = null;
let node: LobbyNode | null = null;
let peerTimer: ReturnType<typeof setInterval> | null = null;
const seeder = new RtcSeeder();
let unsubscribe: Array<() => void> = [];
let loaded: Promise<void> | null = null;

/** Every song this phone knows, to find a saved song's format and fingerprint before sharing it. */
function knownTrack(infohash: string): CatalogTrack | undefined {
  return (
    useCatalog.getState().tracks.find((t) => t.infohash === infohash) ??
    channels.flatMap((c) => c.tracks).find((t) => t.infohash === infohash)
  );
}

function publish() {
  const catalog = useCatalog.getState();
  const view = deriveNearby(
    channels,
    new Set(catalog.blocked),
    new Set(catalog.tracks.map((t) => t.infohash)),
  );
  useNearby.setState(view);
}

const persist = () =>
  void kv.setItem(KEYS.channels, JSON.stringify(channels)).catch(() => undefined);

/** Load what was heard before (re-verified, since a saved file is not trusted either). Safe to call often. */
export function loadNearby(): Promise<void> {
  loaded ??= (async () => {
    try {
      ignored = new Set(JSON.parse((await kv.getItem(KEYS.ignored)) ?? '[]') as string[]);
      const saved = JSON.parse((await kv.getItem(KEYS.channels)) ?? '[]') as NearbyChannel[];
      for (const c of saved) {
        const r = await ingestNearby(channels, c.signed, {
          ignored,
          ownChannelKey: BUILTIN_CHANNEL.publicKey,
        });
        channels = r.channels;
      }
    } catch {
      channels = []; // unreadable history counts as empty
    }
    publish();
    // The channel's blocklist and song list change what Nearby shows.
    useCatalog.subscribe(publish);
  })();
  return loaded;
}

/** Offer every verified song on this phone, except blocked ones (rule 5), and stop offering removed ones. */
function syncSeeding() {
  if (!room) return;
  const saved = useOffline.getState().saved;
  const blocked = new Set(useCatalog.getState().blocked);
  for (const h of seeder.held()) if (!saved[h]) seeder.stop(h);
  for (const h of Object.keys(saved)) {
    const t = knownTrack(h);
    if (!t || blocked.has(t.sha256) || seeder.has(h)) continue;
    seeder.serve(h, () => useOffline.getState().read(t));
  }
}

export async function startLobby(): Promise<void> {
  const s = useNearby.getState();
  if (s.status === 'finding' || s.status === 'joining' || s.status === 'on') return;
  await loadNearby();
  useNearby.setState({ status: 'finding', error: null });
  const address = await getPublicIPv4();
  if (!address) {
    useNearby.setState({
      status: 'error',
      error:
        "Couldn't tell which network you are on (blocked, offline, or IPv6 only). The nearby lobby needs that to find the other devices.",
    });
    return;
  }
  try {
    useNearby.setState({ status: 'joining' });
    const roomId = await roomIdFromAddress(address);
    node = new LobbyNode({
      // Everything verified from others, so a late joiner learns about songs even if the publisher left.
      getManifests: () => channels.slice(0, 20).map((c) => c.signed),
      onManifest: (raw, from) => {
        void ingestNearby(channels, raw, {
          ignored,
          ownChannelKey: BUILTIN_CHANNEL.publicKey,
        }).then((r) => {
          if (!r.changed) return; // not newer: it stops here, so gossip can't loop
          channels = r.channels;
          persist();
          publish();
          syncSeeding();
          node?.broadcast(raw, from); // pass news along
        });
      },
      onPeersChanged: (n) => useNearby.setState({ peers: n }),
    });
    room = joinLobbyRtc(lobbyRoomId(roomId), node);
    // The node counts peers that finished the hello; the room knows connections. Show the larger, honestly.
    peerTimer = setInterval(() => {
      const n = room?.peerCount() ?? 0;
      if (n !== useNearby.getState().peers) useNearby.setState({ peers: n });
    }, 2000);
    useNearby.setState({ status: 'on', room: roomId.slice(0, 6), peers: 0 });
    syncSeeding();
    unsubscribe = [useOffline.subscribe(syncSeeding)];
    await kv.setItem('settings:lobbyEnabled', 'true').catch(() => undefined);
  } catch (e) {
    useNearby.setState({
      status: 'error',
      error: e instanceof Error ? e.message : 'Could not join the lobby.',
    });
  }
}

export async function stopLobby(): Promise<void> {
  unsubscribe.forEach((u) => u());
  unsubscribe = [];
  if (peerTimer) clearInterval(peerTimer);
  peerTimer = null;
  room?.leave();
  room = null;
  node = null;
  seeder.stopAll();
  useNearby.setState({ status: 'off', peers: 0, room: null, error: null });
  await kv.setItem('settings:lobbyEnabled', 'false').catch(() => undefined);
}

/** Rejoin on start if the person left it on last time (like the web's autoStart). */
export async function autoStartLobby(): Promise<void> {
  await loadNearby();
  if ((await kv.getItem('settings:lobbyEnabled').catch(() => null)) === 'true') await startLobby();
}

/** Forget someone's songs; with `block`, also ignore them from now on. */
export async function forgetPublisher(publicKey: string, block: boolean): Promise<void> {
  channels = channels.filter((c) => c.publicKey !== publicKey);
  if (block) {
    ignored.add(publicKey);
    await kv.setItem(KEYS.ignored, JSON.stringify([...ignored])).catch(() => undefined);
  }
  persist();
  publish();
}
