'use client';
import { useEffect, useState } from 'react';
import { ALLOWED_LICENSES } from '@swarmplay/core';
import { canPickFolder, downloadFiles, writeToFolder } from '@/lib/publisher/export';
import { LICENSE_LABEL } from '@/lib/license-labels';
import { useTaggedFiles } from '@/lib/music/tagged-files';
import { usePublisher } from '@/lib/publisher/store';
import { KeySection } from './publish/KeySection';
import { Msg, Section, type Messages } from './publish/parts';
import { TaggedFiles } from './TaggedFiles';

/**
 * Publish tool: create a signed catalog channel entirely in the browser (no terminal, no server).
 * Output is plain files (a signed catalog + audio + .torrent files) that you put on any web host, for example
 * your site's `public` folder.
 */
export function PublishView() {
  const p = usePublisher();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Messages>({});
  const say = (k: string, ok: boolean, text: string) =>
    setMsg((m) => ({ ...m, [k]: { ok, text } }));
  useEffect(() => {
    void p.load();
  }, [p]);

  const tagged = useTaggedFiles();
  const [form, setForm] = useState({
    license: 'CC-BY-4.0',
    licenseUrl: '',
    sourceUrl: '',
    attested: false,
    seedNow: true,
  });
  const [importUrl, setImportUrl] = useState('/catalog/default.json');
  const [includeAll, setIncludeAll] = useState(false);
  const [blockedText, setBlockedText] = useState('');
  const [commitUrl, setCommitUrl] = useState('');
  useEffect(() => setBlockedText(p.blocked.join('\n')), [p.blocked]);

  if (!p.loaded) return <p className="text-muted">Loading…</p>;

  async function addSong(e: React.FormEvent) {
    e.preventDefault();
    if (tagged.items.length === 0) return say('add', false, 'Choose audio files first.');
    setBusy(true);
    let added = 0;
    for (const [i, it] of tagged.items.entries()) {
      const label = `${i + 1} of ${tagged.items.length}`;
      say('add', true, `${label}: hashing and packaging…`);
      const r = await p.addTrack(
        it.file,
        { ...form, title: it.title, artist: it.artist, album: it.album ?? '' },
        (t) => say('add', true, `${label}: ${t}`),
      );
      if (!r.ok) {
        setBusy(false);
        return say('add', false, `“${it.title}”: ${r.message ?? 'Could not add that file.'}`);
      }
      added += 1;
    }
    setBusy(false);
    say(
      'add',
      true,
      `Added ${added === 1 ? `“${tagged.items[0]?.title}”` : `${added} songs`}. Export when you are ready.`,
    );
    tagged.clear();
    setForm({ ...form, attested: false });
    (document.getElementById('publish-file') as HTMLInputElement | null)?.form?.reset();
  }

  async function doGithub() {
    setBusy(true);
    setCommitUrl('');
    say('gh', true, 'Checking access, then building, signing and uploading…');
    try {
      const r = await p.publishToGithub(includeAll);
      setCommitUrl(r.commitUrl);
      say(
        'gh',
        true,
        `Published ${r.summary}. If your Vercel project is connected to this repository, the site updates in about a minute.`,
      );
      if (r.warnings.length) say('warn', false, `Skipped: ${r.warnings.join('; ')}`);
    } catch (e) {
      say('gh', false, e instanceof Error ? e.message : 'Publishing failed.');
    }
    setBusy(false);
  }

  async function doExport(mode: 'folder' | 'download') {
    setBusy(true);
    say('export', true, 'Building and signing…');
    try {
      const { files, summary, warnings } = await p.buildExport(includeAll);
      if (mode === 'folder') {
        const { folder } = await writeToFolder(files);
        say(
          'export',
          true,
          `Wrote ${summary} into “${folder}”.${warnings.length ? ` ${warnings.length} entries were skipped (see below).` : ''}`,
        );
      } else {
        downloadFiles(files);
        say(
          'export',
          true,
          `Downloaded ${summary}. Put them where the folder names say (names use “--” for “/”).`,
        );
      }
      await p.markExported();
      if (warnings.length) say('warn', false, `Skipped: ${warnings.join('; ')}`);
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') say('export', false, 'Cancelled.');
      else say('export', false, e instanceof Error ? e.message : 'Export failed.');
    }
    setBusy(false);
  }

  const set =
    (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
      setForm({ ...form, [k]: e.target.value });

  return (
    <div className="max-w-2xl space-y-6">
      <KeySection msg={msg} say={say} />

      <Section title="2. Channel details">
        <label className="block text-sm">
          Channel name
          <input
            className="input mt-1"
            value={p.config.name}
            maxLength={80}
            onChange={(e) => void p.setConfig({ name: e.target.value })}
          />
        </label>
        <label className="block text-sm">
          Description (optional)
          <input
            className="input mt-1"
            value={p.config.description}
            maxLength={500}
            onChange={(e) => void p.setConfig({ description: e.target.value })}
          />
        </label>
        <label className="block text-sm">
          Where people report a song
          <input
            className="input mt-1"
            value={p.config.reportUrl}
            placeholder="https://github.com/you/repo/issues  or  mailto:you@example.org"
            onChange={(e) => void p.setConfig({ reportUrl: e.target.value })}
          />
        </label>
        <label className="block text-sm">
          Address the audio will be served from
          <input
            className="input mt-1"
            value={p.config.webSeedBase}
            onChange={(e) => void p.setConfig({ webSeedBase: e.target.value })}
          />
          <span className="text-muted text-xs">
            Default is this site&apos;s own <code>/audio</code> folder. Any https host that supports
            range requests works.
          </span>
        </label>
      </Section>

      <Section title="3. Add a song">
        <form onSubmit={addSong} className="space-y-3" aria-busy={busy}>
          <TaggedFiles
            id="publish-file"
            items={tagged.items}
            onPick={tagged.pick}
            onEdit={tagged.edit}
          />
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
              Where it came from (artist page, Jamendo, Free Music Archive, Internet Archive…)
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
          </fieldset>
          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              className="accent-accent mt-1 h-4 w-4"
              checked={form.seedNow}
              onChange={(e) => setForm({ ...form, seedNow: e.target.checked })}
            />
            <span>Also keep a copy in this browser and start sharing it now</span>
          </label>
          <button className="btn btn-primary" disabled={busy}>
            Add song
          </button>
          <Msg m={msg.add ?? null} />
        </form>
      </Section>

      <Section title={`4. Your songs (${p.tracks.length})`}>
        {p.tracks.length === 0 ? <p className="text-muted text-sm">No songs yet.</p> : null}
        <ul className="divide-border divide-y text-sm">
          {p.tracks.map((t) => (
            <li key={t.track.infohash} className="flex items-center justify-between gap-3 py-2">
              <span className="min-w-0">
                <span className="block truncate">
                  {t.track.title}{' '}
                  <span className="text-muted">
                    · {t.track.artist} · {t.track.license}
                  </span>
                </span>
                <span className="text-muted text-xs">
                  {t.hasFile ? 'audio stored in this browser' : 'already published'}
                  {t.exported ? '' : ' · not exported yet'}
                </span>
              </span>
              <button
                className="text-bad text-xs underline"
                onClick={() => void p.removeTrack(t.track.infohash)}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
        <div className="space-y-2 border-t border-[var(--color-border)] pt-3">
          <p className="text-sm">
            Already published a catalog with this key? Load it to keep editing.
          </p>
          <div className="flex gap-2">
            <input
              className="input"
              value={importUrl}
              onChange={(e) => setImportUrl(e.target.value)}
              aria-label="Published catalog address"
            />
            <button
              className="btn"
              disabled={busy || !p.keys}
              onClick={() =>
                void p.importPublished(importUrl).then((r) => say('import', r.ok, r.message))
              }
            >
              Load
            </button>
          </div>
          <Msg m={msg.import ?? null} />
        </div>
      </Section>

      <Section title="5. Takedowns (blocked files)">
        <p className="text-muted text-xs">
          SHA-256 hashes, one per line. Every device that subscribes drops these files on its next
          update.
        </p>
        <textarea
          className="input font-mono"
          rows={3}
          value={blockedText}
          onChange={(e) => setBlockedText(e.target.value)}
          onBlur={() => void p.setBlocked(blockedText.split(/\s+/))}
          aria-label="Blocked hashes"
        />
      </Section>

      <Section title="6. Export">
        <p className="text-muted text-xs">
          Builds the torrents, signs the catalog with your key, and writes plain files:{' '}
          <code>catalog/default.json</code>, <code>catalog/channel.json</code>, <code>audio/…</code>{' '}
          and <code>torrents/…</code>. To publish on this site, choose your project&apos;s{' '}
          <code>apps/web/public</code> folder, then commit and deploy.
        </p>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="accent-accent"
            checked={includeAll}
            onChange={(e) => setIncludeAll(e.target.checked)}
          />{' '}
          Include audio that was already exported before
        </label>
        <div className="flex flex-wrap gap-2">
          {canPickFolder() ? (
            <button
              className="btn btn-primary"
              disabled={busy || !p.keys}
              onClick={() => void doExport('folder')}
            >
              Save into a folder…
            </button>
          ) : null}
          <button
            className="btn"
            disabled={busy || !p.keys}
            onClick={() => void doExport('download')}
          >
            Download the files
          </button>
        </div>
        {!canPickFolder() ? (
          <p className="text-muted text-xs">
            This browser can’t write to a folder directly (use Chrome or Edge for that), so files
            download one by one.
          </p>
        ) : null}
        <Msg m={msg.export ?? null} />
        <Msg m={msg.warn ?? null} />
      </Section>

      <Section title="7. Publish to GitHub (no terminal)">
        <p className="text-muted text-xs">
          Commits the catalog, audio and torrents to your GitHub repository in one step. If your
          Vercel project is connected to that repository, the site redeploys by itself.
        </p>
        <label className="block text-sm">
          Repository
          <input
            className="input mt-1"
            value={p.github.repo}
            placeholder="owner/name"
            onChange={(e) => void p.setGithub({ repo: e.target.value.trim() })}
          />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block text-sm">
            Branch
            <input
              className="input mt-1"
              value={p.github.branch}
              onChange={(e) => void p.setGithub({ branch: e.target.value.trim() })}
            />
          </label>
          <label className="block text-sm">
            Folder for the site&apos;s files
            <input
              className="input mt-1"
              value={p.github.pathPrefix}
              onChange={(e) => void p.setGithub({ pathPrefix: e.target.value.trim() })}
            />
          </label>
        </div>
        <label className="block text-sm">
          GitHub access token
          <input
            type="password"
            autoComplete="off"
            className="input mt-1 font-mono"
            value={p.githubToken}
            placeholder="github_pat_…"
            onChange={(e) => void p.setGithub({ token: e.target.value })}
          />
          <span className="text-muted text-xs">
            Create a <em>fine-grained</em> token at GitHub → Settings → Developer settings →
            Personal access tokens, limited to <strong>this one repository</strong> with{' '}
            <strong>Contents: Read and write</strong> and a short expiry. It is sent only to
            api.github.com.
          </span>
        </label>
        <label className="flex items-start gap-3 text-sm">
          <input
            type="checkbox"
            className="accent-accent mt-1 h-4 w-4"
            checked={p.github.remember}
            onChange={(e) => void p.setGithub({ remember: e.target.checked })}
          />
          <span>
            Remember the token in this browser{' '}
            <span className="text-muted">
              (anyone using this browser profile could then change that repository)
            </span>
          </span>
        </label>
        <div className="flex flex-wrap gap-2">
          <button
            className="btn"
            disabled={busy || !p.github.repo || !p.githubToken}
            onClick={() =>
              void p.checkGithub().then(
                () => say('gh', true, 'The token can write to this repository.'),
                (e: unknown) => say('gh', false, e instanceof Error ? e.message : 'Check failed.'),
              )
            }
          >
            Check access
          </button>
          <button
            className="btn btn-primary"
            disabled={busy || !p.keys || !p.github.repo || !p.githubToken}
            onClick={() => void doGithub()}
          >
            Publish to GitHub
          </button>
        </div>
        <Msg m={msg.gh ?? null} />
        {commitUrl ? (
          <p className="text-sm">
            <a
              className="text-accent underline"
              href={commitUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              View the commit on GitHub
            </a>
          </p>
        ) : null}
      </Section>
    </div>
  );
}
