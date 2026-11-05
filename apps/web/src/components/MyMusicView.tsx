'use client';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { useLobby } from '@/lib/lobby/lobby';
import { backfillCovers } from '@/lib/music/cover-backfill';
import { useLicenseChoice } from '@/lib/music/license-sheet';
import { resolveLocalFile, toCatalogTrack, useLocalLibrary } from '@/lib/music/local-library';
import { getPlayer } from '@/lib/player/player-service';
import { currentTrack, usePlayer } from '@/lib/player/store';
import { alreadySharedNote } from '@/lib/publisher/share-note';
import { usePublisher } from '@/lib/publisher/store';
import { Cover } from './Cover';
import { CoverReportLine } from './CoverReportLine';
import { FolderPicker } from './FolderPicker';
import { LicenseSheet } from './LicenseSheet';

const MAX_BATCH = 50;

/**
 * Your own music folder. Everything here is PRIVATE and plays from the device. Sharing is a separate, deliberate step:
 * choose songs, give their license and source once, confirm you may share them, and they go to the nearby lobby.
 */
export function MyMusicView() {
  const lib = useLocalLibrary();
  const lobby = useLobby();
  const pub = usePublisher();
  const playing = usePlayer(currentTrack);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const lic = useLicenseChoice();
  const [attested, setAttested] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    void lib.load();
    void pub.load();
  }, [lib, pub]);

  const catalog = useMemo(() => lib.tracks.map(toCatalogTrack), [lib.tracks]);
  const toggle = (id: string) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  async function share(e: React.FormEvent) {
    e.preventDefault();
    const chosen = lib.tracks.filter((t) => picked.has(t.id));
    if (chosen.length === 0) return;
    if (chosen.length > MAX_BATCH)
      return setMsg({ ok: false, text: `Share up to ${MAX_BATCH} songs at a time.` });
    const confirmed = lic.consent === 'yes' || attested;
    if (!confirmed)
      return setMsg({ ok: false, text: 'Confirm that you have the right to share these files.' });
    const m = lic.meta();
    if (m.error) return setMsg({ ok: false, text: m.error });
    setBusy(true);
    await pub.ensureKeys();
    let done = 0;
    let helped = 0; // songs someone else was already sharing
    const problems: string[] = [];
    for (const t of chosen) {
      setMsg({ ok: true, text: `Sharing ${done + 1} of ${chosen.length}: ${t.title}…` });
      const file = await resolveLocalFile(t.id);
      if (!file) {
        problems.push(`${t.title}: could not open the file`);
        continue;
      }
      const r = await pub.addTrack(
        file,
        {
          title: t.title,
          artist: t.artist,
          album: t.album,
          ...m,
          attested: confirmed,
          seedNow: true,
        },
        undefined,
        { nearby: true },
      );
      if (r.ok) {
        done++;
        if ((r.alsoSharedBy ?? 0) > 0) helped++;
      } else problems.push(`${t.title}: ${r.message ?? 'skipped'}`);
    }
    if (done > 0) {
      lic.giveConsent();
      await useLobby.getState().publishOwn();
    }
    setBusy(false);
    setPicked(new Set());
    setAttested(false);
    setMsg({
      ok: done > 0,
      text: `Shared ${done} song${done === 1 ? '' : 's'}.${problems.length ? ` Skipped ${problems.length}: ${problems.slice(0, 3).join('; ')}${problems.length > 3 ? '…' : ''}` : ''}${alreadySharedNote(helped)}`,
    });
  }

  return (
    <div className="max-w-3xl space-y-6">
      <section className="glass space-y-3 rounded-[22px] p-5">
        <h2 className="text-xl font-bold tracking-tight">Your music folder</h2>
        {lib.tracks.length === 0 ? (
          <p className="text-muted text-sm">
            Pick a folder of music. It stays on this device and is private.
          </p>
        ) : (
          <p className="text-muted text-sm">
            {lib.tracks.length} songs from “{lib.folderName}”. Private: only you can see them.
          </p>
        )}
        <CoverReportLine />
        {lib.needsAccess ? (
          <p className="text-warn text-sm">
            Your browser needs your permission to read this folder again.{' '}
            <button className="underline" onClick={() => void lib.grantAccess()}>
              Allow access
            </button>
          </p>
        ) : null}
        <div className="flex flex-wrap gap-3">
          <FolderPicker
            primary={lib.tracks.length === 0}
            label={lib.tracks.length ? 'Choose a different folder' : 'Choose music folder'}
          />
          {lib.tracks.length ? (
            <button className="btn" onClick={() => void backfillCovers(true)}>
              Look for covers
            </button>
          ) : null}
          {lib.tracks.length ? (
            <button className="btn" onClick={() => void lib.clear()}>
              Remove from this device&apos;s list
            </button>
          ) : null}
        </div>
      </section>

      {lib.tracks.length > 0 ? (
        <section className="glass space-y-3 rounded-[22px] p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-xl font-bold tracking-tight">Songs</h2>
            <button
              className="text-muted hover:text-fg text-xs underline"
              onClick={() =>
                setPicked(
                  new Set(picked.size ? [] : lib.tracks.slice(0, MAX_BATCH).map((t) => t.id)),
                )
              }
            >
              {picked.size
                ? 'Clear selection'
                : `Select first ${Math.min(MAX_BATCH, lib.tracks.length)}`}
            </button>
          </div>
          <ul className="divide-border divide-y" data-testid="local-songs">
            {lib.tracks.map((t, i) => (
              <li
                key={t.id}
                className={`flex items-center gap-3 rounded-md px-2 py-2 transition-colors hover:bg-surface-2 ${playing?.id === t.id ? 'bg-surface' : ''}`}
              >
                <input
                  type="checkbox"
                  className="accent-accent h-4 w-4"
                  aria-label={`Select ${t.title}`}
                  checked={picked.has(t.id)}
                  onChange={() => toggle(t.id)}
                />
                <button
                  className="btn h-9 w-9 shrink-0 !p-0"
                  aria-label={`Play ${t.title}`}
                  onClick={() =>
                    void getPlayer()?.play(catalog[i] as (typeof catalog)[number], catalog)
                  }
                >
                  ▶
                </button>
                <Cover seed={t.id.slice(6).padEnd(64, '0')} size={36} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{t.title}</p>
                  <p className="text-muted truncate text-xs">
                    {t.artist}
                    {t.album ? ` · ${t.album}` : ''}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {picked.size > 0 ? (
        <section className="glass space-y-3 rounded-[22px] p-5">
          <h2 className="text-xl font-bold tracking-tight">
            Share {picked.size} selected song{picked.size === 1 ? '' : 's'} on this network
          </h2>
          <form onSubmit={share} className="space-y-3" aria-busy={busy}>
            {lic.consent === 'yes' ? null : (
              <>
                <p className="text-muted text-xs">
                  Only share music you are allowed to share. Asked once, then remembered.
                </p>
                <LicenseSheet choice={lic.choice} onChange={lic.setChoice} />
                <label className="flex items-start gap-3 text-sm">
                  <input
                    type="checkbox"
                    className="accent-accent mt-1 h-4 w-4"
                    checked={attested}
                    onChange={(e) => setAttested(e.target.checked)}
                  />
                  <span>I have the right to share these files under this license.</span>
                </label>
              </>
            )}
            <button className="btn btn-primary" disabled={busy}>
              Share on this network
            </button>
          </form>
        </section>
      ) : null}
      {msg ? (
        <p
          role={msg.ok ? 'status' : 'alert'}
          className={`text-sm ${msg.ok ? 'text-good' : 'text-bad'}`}
        >
          {msg.text}
        </p>
      ) : null}

      <section className="glass rounded-[22px] p-5 text-sm">
        {lobby.status === 'on' ? (
          <p>
            You are in the nearby lobby. See what others share on the{' '}
            <Link className="text-accent underline" href="/nearby">
              Nearby page
            </Link>
            .
          </p>
        ) : (
          <p className="flex flex-wrap items-center gap-3">
            You are not in the nearby lobby, so nothing you share is visible yet.
            <button className="btn" onClick={() => void lobby.start()}>
              Join the lobby
            </button>
          </p>
        )}
      </section>
    </div>
  );
}
