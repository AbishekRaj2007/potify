'use client';
import { useState } from 'react';
import { usePublisher } from '@/lib/publisher/store';
import { Msg, Section, type Messages, type Say } from './parts';

interface Props {
  /** Shared with the export step, so the two never run at once. */
  busy: boolean;
  setBusy: (b: boolean) => void;
  /** Also upload audio that was exported before (the export step's checkbox). */
  includeAll: boolean;
  msg: Messages;
  say: Say;
}

/** Step 7: commit the signed catalog, audio and torrents to a GitHub repository with a fine-grained token. */
export function GithubSection({ busy, setBusy, includeAll, msg, say }: Props) {
  const p = usePublisher();
  const [commitUrl, setCommitUrl] = useState('');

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

  return (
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
          Create a <em>fine-grained</em> token at GitHub → Settings → Developer settings → Personal
          access tokens, limited to <strong>this one repository</strong> with{' '}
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
  );
}
