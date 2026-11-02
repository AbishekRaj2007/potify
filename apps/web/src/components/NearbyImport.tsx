'use client';
import { useEffect, useRef, useState } from 'react';
import { ALLOWED_LICENSES } from '@swarmplay/core';
import { LICENSE_LABEL } from '@/lib/license-labels';
import { useLobby } from '@/lib/lobby/lobby';
import { usePublicSwarm } from '@/lib/lobby/public-swarm';
import { useTaggedFiles } from '@/lib/music/tagged-files';
import { usePublisher } from '@/lib/publisher/store';

const REMEMBER_KEY = 'swarmplay.shareDefaults';
const DEFAULTS = { license: 'CC-BY-4.0', licenseUrl: '', sourceUrl: '' };

const loadDefaults = () => {
  try {
    return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(REMEMBER_KEY) ?? '{}') as object) };
  } catch {
    return DEFAULTS;
  }
};

/**
 * Add songs to share: pick files or a whole folder and nothing else. Title, artist and album come from the files' tags.
 * The only thing the files cannot say is their license and source, which the project requires for every shared song, so
 * a small sheet asks for that once per batch (and remembers the last answers). Rights must be confirmed every time.
 */
export function NearbyImport({ joined }: { joined: boolean }) {
  const pub = usePublisher();
  const publicOn = usePublicSwarm((s) => s.status === 'on');
  const tagged = useTaggedFiles();
  const [form, setForm] = useState(DEFAULTS);
  const [attested, setAttested] = useState(false);
  const [alsoPublic, setAlsoPublic] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const folder = useRef<HTMLInputElement>(null);
  const mine = pub.tracks.filter((t) => t.nearby);

  useEffect(() => {
    void usePublisher.getState().load();
    setForm(loadDefaults()); // after mount, so the server render and the first client render match
  }, []);
  useEffect(() => {
    // webkitdirectory is not in React's input typings
    folder.current?.setAttribute('webkitdirectory', '');
  }, []);

  const set =
    (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
      setForm({ ...form, [k]: e.target.value });

  async function share(e: React.FormEvent) {
    e.preventDefault();
    if (tagged.items.length === 0) return;
    setBusy(true);
    await pub.ensureKeys(); // your identity on this network: a key generated here, kept in this browser
    let shared = 0;
    for (const [i, it] of tagged.items.entries()) {
      const label = `${i + 1} of ${tagged.items.length}`;
      setMsg({ ok: true, text: `Preparing ${label}…` });
      const r = await pub.addTrack(
        it.file,
        {
          ...form,
          attested,
          title: it.title,
          artist: it.artist,
          album: it.album ?? '',
          seedNow: true,
        },
        (t) => setMsg({ ok: true, text: `${label}: ${t}` }),
        { nearby: true, public: alsoPublic && publicOn },
      );
      if (!r.ok) {
        setBusy(false);
        return setMsg({
          ok: false,
          text: `“${it.title}”: ${r.message ?? 'Could not share that file.'}`,
        });
      }
      shared += 1;
    }
    try {
      localStorage.setItem(REMEMBER_KEY, JSON.stringify(form));
    } catch {
      // storage unavailable: just ask again next time
    }
    await useLobby.getState().publishOwn();
    if (alsoPublic && publicOn) await usePublicSwarm.getState().syncOwn();
    setBusy(false);
    setMsg({
      ok: true,
      text: `Sharing ${shared === 1 ? `“${tagged.items[0]?.title}”` : `${shared} songs`}. Keep this tab open so others can get them.`,
    });
    tagged.clear();
    setAttested(false);
  }

  return (
    <section className="bg-surface space-y-3 rounded-lg p-5" aria-label="Import songs">
      <h2 className="text-xl font-bold tracking-tight">Import songs</h2>
      <div className="flex flex-wrap gap-3">
        <label className="btn btn-primary cursor-pointer">
          Songs
          <input
            id="nearby-file"
            type="file"
            multiple
            accept="audio/*,.m4a,.mp3,.wav,.flac,.ogg,.opus,.webm"
            className="sr-only"
            onChange={(e) => void tagged.pick(e.target.files)}
          />
        </label>
        <label className="btn cursor-pointer">
          Folder
          <input
            id="nearby-folder"
            ref={folder}
            type="file"
            multiple
            className="sr-only"
            onChange={(e) => void tagged.pick(e.target.files)}
          />
        </label>
      </div>

      {tagged.items.length > 0 ? (
        <form onSubmit={share} className="space-y-3" aria-busy={busy}>
          <p className="text-sm">
            {tagged.items.length} song{tagged.items.length === 1 ? '' : 's'} ready: details were
            read from the files.
          </p>
          <details className="text-sm">
            <summary className="text-muted cursor-pointer">Edit details</summary>
            <ul className="divide-border mt-2 divide-y rounded-lg border border-[var(--color-border)]">
              {tagged.items.map((it, i) => {
                const one = tagged.items.length === 1;
                return (
                  <li key={`${it.file.name}-${i}`} className="grid gap-2 p-2 sm:grid-cols-3">
                    <input
                      className="input"
                      value={it.title}
                      aria-label={one ? 'Title' : `Title of ${it.file.name}`}
                      maxLength={200}
                      onChange={(e) => tagged.edit(i, { title: e.target.value })}
                    />
                    <input
                      className="input"
                      value={it.artist}
                      aria-label={one ? 'Artist' : `Artist of ${it.file.name}`}
                      maxLength={200}
                      onChange={(e) => tagged.edit(i, { artist: e.target.value })}
                    />
                    <input
                      className="input"
                      value={it.album ?? ''}
                      aria-label={one ? 'Album' : `Album of ${it.file.name}`}
                      placeholder="Album"
                      maxLength={200}
                      onChange={(e) => tagged.edit(i, { album: e.target.value })}
                    />
                  </li>
                );
              })}
            </ul>
          </details>
          <fieldset className="space-y-3 rounded-lg border border-[var(--color-border)] p-3">
            <legend className="px-1 text-sm font-medium">License (needed to share)</legend>
            <select
              className="input"
              aria-label="License"
              value={form.license}
              onChange={set('license')}
            >
              {ALLOWED_LICENSES.map((l) => (
                <option key={l} value={l}>
                  {LICENSE_LABEL[l] ?? l}
                </option>
              ))}
            </select>
            <input
              type="url"
              className="input"
              aria-label="Link to the license text"
              value={form.licenseUrl}
              onChange={set('licenseUrl')}
              placeholder="License link, e.g. https://creativecommons.org/licenses/by/4.0/"
              required
            />
            <input
              type="url"
              className="input"
              aria-label="Where it came from"
              value={form.sourceUrl}
              onChange={set('sourceUrl')}
              placeholder="Source link (artist page, Jamendo, Internet Archive…)"
              required
            />
            <label className="flex items-start gap-3 text-sm">
              <input
                type="checkbox"
                className="accent-accent mt-1 h-4 w-4"
                checked={attested}
                onChange={(e) => setAttested(e.target.checked)}
              />
              <span>I have the right to share these files under this license.</span>
            </label>
            {publicOn ? (
              <label className="flex items-start gap-3 text-sm">
                <input
                  type="checkbox"
                  className="accent-accent mt-1 h-4 w-4"
                  checked={alsoPublic}
                  onChange={(e) => setAlsoPublic(e.target.checked)}
                />
                <span>Also offer them to the public swarm</span>
              </label>
            ) : null}
          </fieldset>
          <button className="btn btn-primary" disabled={busy}>
            Share
          </button>
          {!joined ? (
            <p className="text-warn text-xs">
              You haven&apos;t joined the lobby yet: the songs are saved here and will be shared as
              soon as you join.
            </p>
          ) : null}
        </form>
      ) : null}

      {msg ? (
        <p
          role={msg.ok ? 'status' : 'alert'}
          className={`text-sm ${msg.ok ? 'text-good' : 'text-bad'}`}
        >
          {msg.text}
        </p>
      ) : null}

      {mine.length > 0 ? (
        <div className="border-t border-[var(--color-border)] pt-3">
          <h3 className="mb-2 text-sm font-medium">You are sharing ({mine.length})</h3>
          <ul className="divide-border divide-y text-sm">
            {mine.map((t) => (
              <li key={t.track.infohash} className="flex items-center justify-between gap-3 py-2">
                <span className="truncate">
                  {t.track.title} <span className="text-muted">· {t.track.artist}</span>
                </span>
                {publicOn ? (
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
                ) : null}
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
    </section>
  );
}
