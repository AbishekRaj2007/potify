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
      <p className="bg-surface rounded-lg p-6">
        This song is not in your catalog (it may have been removed or blocked).
      </p>
    );
  const h = hue(track.sha256);
  const channel = channelOf[track.infohash];

  return (
    <article className="-mx-4 -mt-16 md:-mx-6">
      {/* header, tinted with the cover's colour and running up behind the top bar */}
      <header
        className="flex flex-wrap items-end gap-6 px-4 pt-24 pb-6 md:px-6"
        style={{
          background: `linear-gradient(180deg, hsl(${h} 45% 38%) 0%, hsl(${h} 35% 24%) 100%)`,
        }}
      >
        <Cover
          seed={track.sha256}
          size={232}
          className="!h-[192px] !w-[192px] !rounded shadow-2xl shadow-black/60 md:!h-[232px] md:!w-[232px]"
        />
        <div className="min-w-0">
          <p className="text-sm font-bold">Song</p>
          <h1 className="my-2 text-4xl leading-tight font-extrabold tracking-tight [overflow-wrap:anywhere] md:text-6xl">
            {track.title}
          </h1>
          <p className="text-sm">
            <span className="font-bold">{track.artist}</span>
            {track.album ? <span className="text-white/80"> · {track.album}</span> : null}
            <span className="text-white/80"> · {track.license}</span>
            {fmt(track.durationS) ? (
              <span className="text-white/80"> · {fmt(track.durationS)}</span>
            ) : null}
          </p>
        </div>
      </header>

      <div
        className="px-4 py-6 md:px-6"
        style={{
          background: `linear-gradient(180deg, hsl(${h} 35% 24% / 0.55) 0%, transparent 220px)`,
        }}
      >
        <TrackActions track={track} />

        <section className="mt-10 max-w-3xl" aria-label="About this song">
          <h2 className="mb-3 text-2xl font-bold tracking-tight">About this song</h2>
          <dl className="bg-surface grid grid-cols-[max-content_1fr] gap-x-8 gap-y-3 rounded-lg p-5 text-sm">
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
