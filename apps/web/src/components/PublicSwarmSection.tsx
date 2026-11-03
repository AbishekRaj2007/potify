'use client';
import { useCatalog } from '@/lib/catalog/store';
import { usePublicSwarm } from '@/lib/lobby/public-swarm';
import { TrackList } from './TrackList';

/**
 * Nearby page, public part: opt-in membership of the public swarm (everyone, anywhere, placed in rooms automatically)
 * and the songs strangers share there. The label "unverified" is the point: licenses and sources are listed, nobody checked.
 */
export function PublicSwarmSection() {
  const swarm = usePublicSwarm();
  const { publicTracks, channels, forgetNearby } = useCatalog();
  const people = channels.filter((c) => c.public);
  const on = swarm.status === 'on';

  return (
    <section className="bg-surface space-y-3 rounded-lg p-5" aria-label="Public swarm">
      <h2 className="text-xl font-bold tracking-tight">The public swarm ({publicTracks.length})</h2>
      <p className="text-muted text-xs">
        Everyone who joins, anywhere, is put in a room automatically (rooms hold about 24 devices;
        new ones open as people arrive). You see what members choose to share publicly. Members can
        see your IP address, as in any peer-to-peer network. Your own folder is never shared.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        {swarm.status === 'off' || swarm.status === 'error' ? (
          <button className="btn btn-primary" onClick={() => void swarm.start()}>
            Join the public swarm
          </button>
        ) : (
          <button className="btn" onClick={() => void swarm.stop()}>
            Leave the public swarm
          </button>
        )}
        <span role="status" data-testid="public-status" className="text-muted text-sm">
          {on
            ? `In room ${swarm.shard} · ${swarm.peers} other device${swarm.peers === 1 ? '' : 's'} here`
            : swarm.status === 'joining'
              ? 'Joining…'
              : 'Not joined'}
        </span>
      </div>
      {on ? (
        <label className="flex items-start gap-3 text-sm">
          <input
            type="checkbox"
            className="accent-accent mt-1 h-4 w-4"
            checked={swarm.shareAll}
            onChange={(e) => void swarm.setShareAll(e.target.checked)}
          />
          <span>Also offer the songs I share on Nearby to everyone in the public swarm</span>
        </label>
      ) : null}
      {swarm.error ? (
        <p role="alert" className="text-bad text-sm">
          {swarm.error}
        </p>
      ) : null}
      <p className="text-warn text-xs">
        Unverified: each song lists a license and a source, but nobody has checked them. Report
        anything that should not be here by blocking the person sharing it.
      </p>
      <TrackList
        tracks={publicTracks}
        emptyText={
          on
            ? 'Nothing shared yet. Songs appear as members share them.'
            : 'Join the public swarm to see what members share.'
        }
      />
      {people.length > 0 ? (
        <div className="border-t border-[var(--color-border)] pt-3">
          <h3 className="mb-2 text-sm font-medium">Members sharing</h3>
          <ul className="divide-border divide-y text-sm">
            {people.map((c) => (
              <li key={c.publicKey} className="flex items-center justify-between gap-3 py-2">
                <span className="truncate">
                  {c.name}{' '}
                  <span className="text-muted font-mono text-xs">{c.publicKey.slice(0, 8)}</span>
                </span>
                <button
                  className="text-bad text-xs underline"
                  title="Forget and ignore this person from now on"
                  onClick={() => void forgetNearby(c.publicKey, true)}
                >
                  Block
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
