'use client';
import { useEffect, useState } from 'react';

/** What `pnpm mobile:release` writes to /android-latest.json. Untrusted until checked (it is just a file). */
interface ApkFile {
  abi: string;
  note: string;
  name: string;
  sizeBytes: number;
  sha256: string;
  url: string;
}
interface Release {
  versionName: string;
  versionCode: number;
  publishedAt: string;
  minAndroid: string;
  files: ApkFile[];
}

function parseRelease(raw: unknown): Release | null {
  const r = raw as Partial<Release> | null;
  if (!r || typeof r.versionName !== 'string' || !Array.isArray(r.files)) return null;
  const files = r.files.filter(
    (f): f is ApkFile =>
      typeof f?.url === 'string' &&
      f.url.startsWith('https://') &&
      typeof f.name === 'string' &&
      /^[0-9a-f]{64}$/.test(String(f.sha256)) &&
      typeof f.sizeBytes === 'number',
  );
  return files.length > 0
    ? {
        versionName: r.versionName,
        versionCode: Number(r.versionCode),
        publishedAt: String(r.publishedAt ?? ''),
        minAndroid: String(r.minAndroid ?? '7.0'),
        files,
      }
    : null;
}

const mb = (b: number) => `${(b / 1024 / 1024).toFixed(0)} MB`;

/** The download page: the latest APKs with size and fingerprint, how to install, and what the app shares. */
export function DownloadView() {
  const [state, setState] = useState<'loading' | 'none' | Release>('loading');

  useEffect(() => {
    fetch('/android-latest.json', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: unknown) => setState(parseRelease(j) ?? 'none'))
      .catch(() => setState('none'));
  }, []);

  if (state === 'loading') return <p className="text-muted">Looking for the latest version…</p>;
  if (state === 'none')
    return (
      <section className="glass max-w-2xl rounded-[22px] p-5">
        <h2 className="text-xl font-bold tracking-tight">Coming soon</h2>
        <p className="text-muted mt-2 text-sm">
          The Android app is not published yet. Check back soon; the web app works on phones in the
          meantime.
        </p>
      </section>
    );

  const [main, ...others] = state.files;
  return (
    <div className="max-w-2xl space-y-6">
      <section className="glass space-y-4 rounded-[22px] p-5">
        <h2 className="text-xl font-bold tracking-tight">Swarmplay {state.versionName}</h2>
        <p className="text-muted text-sm">
          Android {state.minAndroid} or newer
          {state.publishedAt ? ` · released ${state.publishedAt.slice(0, 10)}` : ''}
        </p>
        {main ? (
          <a className="btn btn-primary inline-block" href={main.url} rel="noopener">
            Download for most phones ({mb(main.sizeBytes)})
          </a>
        ) : null}
        {others.map((f) => (
          <p key={f.name} className="text-sm">
            {f.note}?{' '}
            <a className="text-accent underline" href={f.url} rel="noopener">
              {f.name} ({mb(f.sizeBytes)})
            </a>
          </p>
        ))}
        <details className="text-muted text-xs">
          <summary className="cursor-pointer">Check your download (SHA-256)</summary>
          <ul className="mt-2 space-y-1 font-mono break-all">
            {state.files.map((f) => (
              <li key={f.name}>
                {f.name}: {f.sha256}
              </li>
            ))}
          </ul>
        </details>
      </section>

      <section className="glass space-y-3 rounded-[22px] p-5">
        <h2 className="text-xl font-bold tracking-tight">How to install</h2>
        <ol className="list-decimal space-y-2 pl-5 text-sm">
          <li>Download the file above on your phone.</li>
          <li>
            Open it. Android asks to allow installing apps from your browser: allow it for this one
            install (you can turn it off again afterwards).
          </li>
          <li>
            Play Protect may say the developer is unrecognised. That is normal for apps installed
            outside the Play Store; choose to install anyway if you trust this site.
          </li>
          <li>
            Updates: the app tells you when a new version is out. Install it the same way, over the
            old one; your saved songs and likes stay.
          </li>
        </ol>
      </section>

      <section className="glass space-y-2 rounded-[22px] p-5">
        <h2 className="text-xl font-bold tracking-tight">What it shares</h2>
        <p className="text-muted text-sm">
          No account and no server database: your library, likes and saved songs stay on your phone.
          In Nearby, devices in the same room can see your connection&apos;s IP address, as with any
          peer-to-peer connection, and public Nostr relays introduce the devices to each other.
        </p>
      </section>
    </div>
  );
}
