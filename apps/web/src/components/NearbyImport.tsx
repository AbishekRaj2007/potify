'use client';
import { useEffect, useRef, useState } from 'react';
import { useLobby } from '@/lib/lobby/lobby';
import { usePublicSwarm } from '@/lib/lobby/public-swarm';
import { useLicenseChoice } from '@/lib/music/license-sheet';
import { useTaggedFiles, type TaggedFile } from '@/lib/music/tagged-files';
import { alreadySharedNote } from '@/lib/publisher/share-note';
import { usePublisher } from '@/lib/publisher/store';
import { LicenseSheet } from './LicenseSheet';

/**
 * Add songs to share: pick files or a folder, and that is all. Title, artist and album come from the files' tags.
 * The project requires a license, a source and a rights confirmation for every shared song, so the FIRST time a small
 * sheet asks for them; the answers are remembered and later imports start sharing straight after you pick the files.
 */
export function NearbyImport({ joined }: { joined: boolean }) {
  const pub = usePublisher();
  const shareAll = usePublicSwarm((s) => s.shareAll);
  const tagged = useTaggedFiles();
  const lic = useLicenseChoice();
  const [attested, setAttested] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const folder = useRef<HTMLInputElement>(null);
  const mine = pub.tracks.filter((t) => t.nearby);

  useEffect(() => {
    void usePublisher.getState().load();
    // webkitdirectory is not in React's input typings
    folder.current?.setAttribute('webkitdirectory', '');
  }, []);

  async function run(items: TaggedFile[], confirmed: boolean) {
    const m = lic.meta();
    if (m.error) return setMsg({ ok: false, text: m.error });
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await pub.ensureKeys(); // your identity on this network: a key generated here, kept in this browser
      let shared = 0;
      let helped = 0; // songs someone else was already sharing
      const problems: string[] = [];
      for (const [i, it] of items.entries()) {
        const label = `${i + 1} of ${items.length}`;
        setMsg({ ok: true, text: `Sharing ${label}: ${it.title}…` });
        const r = await pub.addTrack(
          it.file,
          {
            ...m,
            attested: confirmed,
            title: it.title,
            artist: it.artist,
            album: it.album ?? '',
            seedNow: true,
          },
          undefined,
          { nearby: true, public: shareAll },
        );
        if (r.ok) {
          shared += 1;
          if ((r.alsoSharedBy ?? 0) > 0) helped += 1;
        } else problems.push(`${it.title}: ${r.message ?? 'could not share'}`);
      }
      if (shared > 0) {
        lic.giveConsent();
        await useLobby.getState().publishOwn();
        if (shareAll) await usePublicSwarm.getState().syncOwn();
      }
      setMsg({
        ok: shared > 0,
        text: `${shared === 0 ? 'Nothing shared' : `Sharing ${shared} song${shared === 1 ? '' : 's'}`}.${
          problems.length
            ? ` Skipped ${problems.length}: ${problems.slice(0, 3).join('; ')}${problems.length > 3 ? '…' : ''}`
            : ' Keep this tab open so others can get them.'
        }${alreadySharedNote(helped)}`,
      });
    } finally {
      running.current = false;
      setBusy(false);
      tagged.clear();
      setAttested(false);
    }
  }

  // Already agreed once: start sharing as soon as files are picked.
  useEffect(() => {
    if (lic.consent === 'yes' && tagged.items.length > 0 && !running.current)
      void run(tagged.items, true);
  }, [tagged.items]);

  const needsSheet = lic.consent === 'no' && tagged.items.length > 0;

  return (
    <section className="glass space-y-3 rounded-[22px] p-5" aria-label="Import songs">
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
            disabled={busy}
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = ''; // so picking the same files again still counts as a change
              void tagged.pick(files);
            }}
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
            disabled={busy}
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = ''; // so picking the same files again still counts as a change
              void tagged.pick(files);
            }}
          />
        </label>
      </div>

      {needsSheet ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run(tagged.items, attested);
          }}
          className="space-y-3"
          aria-busy={busy}
        >
          <p className="text-sm">
            {tagged.items.length} song{tagged.items.length === 1 ? '' : 's'} ready. One question
            first (asked once, then remembered): what license do they have?
          </p>
          <fieldset className="space-y-3 rounded-lg border border-[var(--color-border)] p-3">
            <legend className="px-1 text-sm font-medium">License (needed to share)</legend>
            <LicenseSheet choice={lic.choice} onChange={lic.setChoice} />
            <label className="flex items-start gap-3 text-sm">
              <input
                type="checkbox"
                className="accent-accent mt-1 h-4 w-4"
                checked={attested}
                onChange={(e) => setAttested(e.target.checked)}
              />
              <span>I have the right to share music under this license.</span>
            </label>
          </fieldset>
          <button className="btn btn-primary" disabled={busy}>
            Share
          </button>
        </form>
      ) : null}

      {!joined ? (
        <p className="text-warn text-xs">
          You haven&apos;t joined the lobby yet: songs are saved here and shared as soon as you
          join.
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

      {lic.consent === 'yes' ? (
        <button className="text-muted hover:text-fg text-xs underline" onClick={lic.reset}>
          Change the license I share under
        </button>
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
