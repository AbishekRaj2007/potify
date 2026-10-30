'use client';
import { useCatalog } from '@/lib/catalog/store';
import { Cover } from './Cover';
import { TrackActions } from './TrackActions';

const isHttp = (s?: string | null) => Boolean(s && /^https?:\/\//.test(s));

export function TrackView({ id }: { id: string }) {
  const { tracks, nearbyTracks, ready } = useCatalog();
  const track = tracks.find((t) => t.id === id) ?? nearbyTracks.find((t) => t.id === id);
  if (!ready) return <p className="text-muted">Loading…</p>;
  if (!track)
    return (
      <p className="card">
        This song is not in your catalog (it may have been removed or blocked).
      </p>
    );
  return (
    <article>
      <div className="mb-6 flex items-center gap-4">
        <Cover seed={track.sha256} size={96} />
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-semibold">{track.title}</h1>
          <p className="text-muted">
            {track.artist}
            {track.album ? ` · ${track.album}` : ''}
          </p>
        </div>
      </div>
      <TrackActions track={track} />
      <dl className="card mt-6 grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm">
        <dt className="text-muted">License</dt>
        <dd>
          {isHttp(track.licenseUrl) ? (
            <a
              className="text-accent underline"
              href={track.licenseUrl as string}
              rel="noopener noreferrer"
              target="_blank"
            >
              {track.license}
            </a>
          ) : (
            track.license
          )}
        </dd>
        <dt className="text-muted">Source</dt>
        <dd className="break-all">
          {isHttp(track.sourceUrl) ? (
            <a
              className="text-accent underline"
              href={track.sourceUrl as string}
              rel="noopener noreferrer"
              target="_blank"
            >
              {track.sourceUrl}
            </a>
          ) : (
            (track.sourceUrl ?? 'n/a')
          )}
        </dd>
        <dt className="text-muted">Format</dt>
        <dd>
          {track.format.toUpperCase()} · {track.bitrateKbps} kbps ·{' '}
          {(track.sizeBytes / 1024 / 1024).toFixed(1)} MB
        </dd>
        <dt className="text-muted">Content hash</dt>
        <dd className="font-mono text-xs break-all">sha256:{track.sha256}</dd>
        <dt className="text-muted">Swarm id</dt>
        <dd className="font-mono text-xs break-all">{track.infohash}</dd>
      </dl>
    </article>
  );
}
