'use client';
import { SELF_SOURCE } from '@swarmplay/core';
import { useCatalog } from '@/lib/catalog/store';
import { Cover } from './Cover';
import { TrackActions } from './TrackActions';

const isHttp = (s?: string | null) => Boolean(s && /^https?:\/\//.test(s));
const hue = (seed: string) => parseInt(seed.slice(0, 4) || '0', 16) % 360;
const fmt = (s: number) =>
  s > 0 ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '';

export function TrackView({ id }: { id: string }) {
  const { tracks, nearbyTracks, publicTracks, channelOf, ready } = useCatalog();
  const track =
    tracks.find((t) => t.id === id) ??
    nearbyTracks.find((t) => t.id === id) ??
    publicTracks.find((t) => t.id === id);
  if (!ready) return <p className="text-muted">Loading…</p>;
  if (!track)
    return (
      <p className="glass rounded-[22px] p-6">
        This song is not in your catalog (it may have been removed or blocked).
      </p>
    );
  const h = hue(track.sha256);
  const channel = channelOf[track.infohash];

  return (
    <article>
      {/* header: artwork and title, with a soft glow of the cover's colour behind */}
      <header className="relative flex flex-wrap items-end gap-6 pt-2 pb-6">
        <span
          aria-hidden
          className="pointer-events-none absolute -top-24 -left-16 h-72 w-72 rounded-full opacity-40 blur-3xl"
          style={{ background: `hsl(${h} 70% 50%)` }}
        />
        <Cover
          seed={track.sha256}
          size={232}
          className="relative !h-[192px] !w-[192px] !rounded-[24px] shadow-2xl shadow-black/30 md:!h-[232px] md:!w-[232px]"
        />
        <div className="relative min-w-0">
          <p className="text-accent text-sm font-semibold">Song</p>
          <h1 className="my-1 text-4xl leading-tight font-bold tracking-tight [overflow-wrap:anywhere] md:text-5xl">
            {track.title}
          </h1>
          <p className="text-sm">
            <span className="font-semibold">{track.artist}</span>
            {track.album ? <span className="text-muted"> · {track.album}</span> : null}
            <span className="text-muted"> · {track.license}</span>
            {fmt(track.durationS) ? (
              <span className="text-muted"> · {fmt(track.durationS)}</span>
            ) : null}
          </p>
        </div>
      </header>

      <div className="py-2">
        <TrackActions track={track} />

        <section className="mt-10 max-w-3xl" aria-label="About this song">
          <h2 className="mb-3 text-2xl font-bold tracking-tight">About this song</h2>
          <dl className="grid grid-cols-[max-content_1fr] gap-x-8 gap-y-3 glass rounded-[22px] p-5 text-sm">
            <dt className="text-muted">License</dt>
            <dd>
              {isHttp(track.licenseUrl) ? (
                <a
                  className="text-accent hover:underline"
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
                  className="text-accent hover:underline"
                  href={track.sourceUrl as string}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  {track.sourceUrl}
                </a>
              ) : track.sourceUrl === SELF_SOURCE ? (
                "The sharer's own work (they confirmed they have the right to share it)"
              ) : (
                (track.sourceUrl ?? 'n/a')
              )}
            </dd>
            {channel ? (
              <>
                <dt className="text-muted">Shared by</dt>
                <dd>{channel.name}</dd>
              </>
            ) : null}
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
        </section>
      </div>
    </article>
  );
}
