'use client';
import { useEffect } from 'react';
import { useCatalog } from '@/lib/catalog/store';
import { useLobby } from '@/lib/lobby/lobby';
import { usePublisher } from '@/lib/publisher/store';
import { PublicSwarmSection } from './PublicSwarmSection';
import { NearbyImport } from './NearbyImport';
import { TrackList } from './TrackList';

const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="bg-surface space-y-3 rounded-lg p-5">
    <h2 className="text-xl font-bold tracking-tight">{title}</h2>
    {children}
  </section>
);

/**
 * Nearby: a lobby for everyone on the same network (same wifi). Anyone can share a song here and anyone can play the
 * songs others share. Catalogs travel device to device; so do the songs. Nothing is uploaded to any server.
 */
export function NearbyView() {
  const lobby = useLobby();
  const pub = usePublisher();
  const { nearbyTracks, channels, forgetNearby } = useCatalog();
  useEffect(() => {
    void pub.load();
    void useCatalog.getState().load();
  }, [pub]);

  const publishers = channels.filter((c) => c.lobby && !c.public);
  const joined = lobby.status === 'on';

  return (
    <div className="max-w-2xl space-y-6">
      <Section title="This network's lobby">
        <p className="text-muted text-xs">
          Everyone who joins from the same wifi lands in the same room. You then see what they share
          and they see what you share. Songs go straight from device to device.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          {joined ? (
            <button className="btn" onClick={() => void lobby.stop()}>
              Leave the lobby
            </button>
          ) : (
            <button
              className="btn btn-primary"
              disabled={lobby.status === 'finding' || lobby.status === 'joining'}
              onClick={() => void lobby.start()}
            >
              {lobby.status === 'finding'
                ? 'Finding your network…'
                : lobby.status === 'joining'
                  ? 'Joining…'
                  : 'Join the lobby'}
            </button>
          )}
          <span
            data-testid="lobby-status"
            className={`text-sm ${joined ? 'text-good' : 'text-muted'}`}
          >
            {joined
              ? `Joined room ${lobby.room} · ${lobby.peers} other device${lobby.peers === 1 ? '' : 's'} connected`
              : 'Not joined'}
          </span>
        </div>
        {joined && lobby.trackers && lobby.trackers.reachable === 0 ? (
          <p role="alert" className="text-warn text-sm">
            This network blocks torrent trackers (0 of {lobby.trackers.total} reachable), which
            schools and offices often do. Nearby falls back to finding devices through Nostr relays
            over normal HTTPS. If no device shows up, the firewall is also blocking WebRTC; try
            another network or mobile data.
          </p>
        ) : null}
        {lobby.error ? (
          <p role="alert" className="text-bad text-sm">
            {lobby.error}
          </p>
        ) : null}
        <p className="text-muted text-xs">
          How it works and what it reveals: your browser asks a public STUN server for your
          network&apos;s public address (or, if STUN is blocked, a public HTTPS service) and uses a
          hash of it as the room name; a public tracker or Nostr relay introduces devices that
          arrive at the same room. Devices on the same network (or sharing one carrier-level
          address) can then connect, see which songs you share, and see your connection&apos;s
          address, as with any peer-to-peer connection. If a wifi network isolates its devices from
          each other, the lobby can&apos;t connect them.
        </p>
      </Section>

      <NearbyImport joined={joined} />

      <Section title={`Shared by others on this network (${nearbyTracks.length})`}>
        <p className="text-muted text-xs">
          These come from people you haven&apos;t chosen to trust. Each lists its license and
          source, but nobody has checked them. A song can only be played while someone who has it
          keeps their tab open.
        </p>
        <TrackList
          tracks={nearbyTracks}
          emptyText={
            joined
              ? 'Nothing shared yet. Songs appear here as soon as someone nearby shares one.'
              : 'Join the lobby to see what people on this network share.'
          }
        />
        {publishers.length > 0 ? (
          <div className="border-t border-[var(--color-border)] pt-3">
            <h3 className="mb-2 text-sm font-medium">People sharing</h3>
            <ul className="divide-border divide-y text-sm">
              {publishers.map((c) => (
                <li key={c.publicKey} className="flex items-center justify-between gap-3 py-2">
                  <span className="truncate">
                    {c.name}{' '}
                    <span className="text-muted font-mono text-xs">{c.publicKey.slice(0, 8)}</span>
                  </span>
                  <span className="flex gap-3">
                    <button
                      className="text-muted hover:text-fg text-xs underline"
                      onClick={() => void forgetNearby(c.publicKey)}
                    >
                      Forget
                    </button>
                    <button
                      className="text-bad text-xs underline"
                      title="Forget and ignore this person from now on"
                      onClick={() => void forgetNearby(c.publicKey, true)}
                    >
                      Block
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </Section>
      <PublicSwarmSection />
    </div>
  );
}
