'use client';
import { useEffect, useState } from 'react';
import { ALLOWED_LICENSES } from '@swarmplay/core';
import { useCatalog } from '@/lib/catalog/store';
import { LICENSE_LABEL } from '@/lib/license-labels';
import { useLobby } from '@/lib/lobby/lobby';
import { usePublicSwarm } from '@/lib/lobby/public-swarm';
import { usePublisher } from '@/lib/publisher/store';
import { PublicSwarmSection } from './PublicSwarmSection';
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
  const [file, setFile] = useState<File | null>(null);
  const [form, setForm] = useState({
    title: '',
    artist: '',
    album: '',
    license: 'CC-BY-4.0',
    licenseUrl: '',
    sourceUrl: '',
    attested: false,
  });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [alsoPublic, setAlsoPublic] = useState(false);

  useEffect(() => {
    void pub.load();
    void useCatalog.getState().load();
  }, [pub]);

  const mine = pub.tracks.filter((t) => t.nearby);
  const publishers = channels.filter((c) => c.lobby && !c.public);
  const joined = lobby.status === 'on';

  async function share(e: React.FormEvent) {
    e.preventDefault();
    if (!file) return setMsg({ ok: false, text: 'Choose an audio file first.' });
    setBusy(true);
    setMsg({ ok: true, text: 'Preparing…' });
    await pub.ensureKeys(); // your identity on this network: a key generated here, kept in this browser
    const r = await pub.addTrack(
      file,
      { ...form, seedNow: true },
      (t) => setMsg({ ok: true, text: t }),
      { nearby: true, public: alsoPublic },
    );
    if (r.ok) {
      await useLobby.getState().publishOwn();
      if (alsoPublic) await usePublicSwarm.getState().syncOwn();
    }
    setBusy(false);
    setMsg({
      ok: r.ok,
      text: r.ok
        ? `Sharing “${form.title}”. Keep this tab open so others can get it.`
        : (r.message ?? 'Could not share that file.'),
    });
    if (r.ok) {
      setFile(null);
      setForm({ ...form, title: '', artist: '', album: '', attested: false });
      (document.getElementById('nearby-file') as HTMLInputElement | null)?.form?.reset();
    }
  }

  const set =
    (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
      setForm({ ...form, [k]: e.target.value });

  return (
    <div className="max-w-2xl space-y-6">
      <Section title="1. This network's lobby">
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

      <Section title="2. Share a song with this network">
        <form onSubmit={share} className="space-y-3" aria-busy={busy}>
          <label className="block text-sm">
            Your name on this network (optional)
            <input
              className="input mt-1"
              value={pub.nearbyName}
              maxLength={40}
              onChange={(e) => void pub.setNearbyName(e.target.value)}
              placeholder="e.g. Abishek"
            />
          </label>
          <label className="block text-sm">
            Audio file (MP3, M4A, WAV, FLAC, OGG or WebM, up to 100 MB)
            <input
              id="nearby-file"
              type="file"
              accept="audio/*,.m4a,.mp3,.wav,.flac,.ogg,.opus,.webm"
              className="input mt-1"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              required
            />
          </label>
          <label className="block text-sm">
            Title
            <input
              className="input mt-1"
              value={form.title}
              onChange={set('title')}
              maxLength={200}
              required
            />
          </label>
          <label className="block text-sm">
            Artist
            <input
              className="input mt-1"
              value={form.artist}
              onChange={set('artist')}
              maxLength={200}
              required
            />
          </label>
          <label className="block text-sm">
            Album (optional)
            <input
              className="input mt-1"
              value={form.album}
              onChange={set('album')}
              maxLength={200}
            />
          </label>
          <fieldset className="space-y-3 rounded-lg border border-[var(--color-border)] p-3">
            <legend className="px-1 text-sm font-medium">License (required)</legend>
            <label className="block text-sm">
              License
              <select className="input mt-1" value={form.license} onChange={set('license')}>
                {ALLOWED_LICENSES.map((l) => (
                  <option key={l} value={l}>
                    {LICENSE_LABEL[l] ?? l}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-sm">
              Link to the license text
              <input
                type="url"
                className="input mt-1"
                value={form.licenseUrl}
                onChange={set('licenseUrl')}
                placeholder="https://creativecommons.org/licenses/by/4.0/"
                required
              />
            </label>
            <label className="block text-sm">
              Where it came from
              <input
                type="url"
                className="input mt-1"
                value={form.sourceUrl}
                onChange={set('sourceUrl')}
                placeholder="https://"
                required
              />
            </label>
            <label className="flex items-start gap-3 text-sm">
              <input
                type="checkbox"
                className="accent-accent mt-1 h-4 w-4"
                checked={form.attested}
                onChange={(e) => setForm({ ...form, attested: e.target.checked })}
              />
              <span>
                I have the right to share this file under the license above, and the links are
                correct.
              </span>
            </label>
            <label className="flex items-start gap-3 text-sm">
              <input
                type="checkbox"
                className="accent-accent mt-1 h-4 w-4"
                checked={alsoPublic}
                onChange={(e) => setAlsoPublic(e.target.checked)}
              />
              <span>
                Also offer this song to the <strong>public swarm</strong> (anyone, anywhere who has
                joined it). Off by default; you can change it per song below.
              </span>
            </label>
          </fieldset>
          <button className="btn btn-primary" disabled={busy}>
            Share on this network
          </button>
          {!joined ? (
            <p className="text-warn text-xs">
              You haven&apos;t joined the lobby yet: the song is saved here and will be shared as
              soon as you join.
            </p>
          ) : null}
          {msg ? (
            <p
              role={msg.ok ? 'status' : 'alert'}
              className={`text-sm ${msg.ok ? 'text-good' : 'text-bad'}`}
            >
              {msg.text}
            </p>
          ) : null}
        </form>
        {mine.length > 0 ? (
          <div className="border-t border-[var(--color-border)] pt-3">
            <h3 className="mb-2 text-sm font-medium">You are sharing ({mine.length})</h3>
            <ul className="divide-border divide-y text-sm">
              {mine.map((t) => (
                <li key={t.track.infohash} className="flex items-center justify-between gap-3 py-2">
                  <span className="truncate">
                    {t.track.title} <span className="text-muted">· {t.track.artist}</span>
                  </span>
                  <button
                    className="text-muted hover:text-fg text-xs underline"
                    onClick={() =>
                      void pub
                        .setPublic(t.track.infohash, !t.public)
                        .then(() => usePublicSwarm.getState().syncOwn())
                    }
                  >
                    {t.public ? 'Public: stop' : 'Make public'}
                  </button>
                  <button
                    className="text-bad text-xs underline"
                    onClick={() =>
                      void pub
                        .removeTrack(t.track.infohash)
                        .then(() => useLobby.getState().publishOwn())
                        .then(() => usePublicSwarm.getState().syncOwn())
                    }
                  >
                    Stop sharing
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </Section>

      <Section title={`3. Shared by others on this network (${nearbyTracks.length})`}>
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
