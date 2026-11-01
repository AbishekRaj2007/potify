'use client';
import { useState } from 'react';
import { useCatalog } from '@/lib/catalog/store';

/**
 * Catalog channels. A channel is a signed list of songs; you subscribe by its address AND its public key.
 * The key is what you trust: a manifest signed by any other key is rejected, so a hijacked web address can't
 * slip songs into your library.
 */
export function ChannelsSection() {
  const { channels: all, refreshing, refresh, addChannel, removeChannel, tracks } = useCatalog();
  const channels = all.filter((c) => !c.lobby); // people met on the same network are listed on the Nearby page
  const [url, setUrl] = useState('');
  const [key, setKey] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const r = await addChannel(url, key);
    setBusy(false);
    setMsg({
      ok: r.ok,
      text: r.ok
        ? 'Subscribed. Its songs are in your library.'
        : (r.message ?? 'Could not add that channel.'),
    });
    if (r.ok) {
      setUrl('');
      setKey('');
    }
  }

  return (
    <section className="bg-surface space-y-4 rounded-lg p-5">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-bold tracking-tight">Catalog channels</h2>
        <button className="btn" disabled={refreshing} onClick={() => void refresh()}>
          {refreshing ? 'Checking…' : 'Check for updates'}
        </button>
      </div>
      <p className="text-muted text-xs">
        {tracks.length} songs from {channels.length} channel{channels.length === 1 ? '' : 's'}.
        Everything is verified on this device.
      </p>
      <ul className="space-y-2">
        {channels.map((c) => (
          <li key={c.publicKey} className="bg-surface-2 rounded-md p-3 text-sm">
            <div className="flex items-center justify-between gap-2">
              <strong className="truncate">
                {c.name}
                {c.builtin ? ' (built in)' : ''}
              </strong>
              {!c.builtin ? (
                <button
                  className="text-bad text-xs underline"
                  onClick={() => void removeChannel(c.publicKey)}
                >
                  Remove
                </button>
              ) : null}
            </div>
            <p className="text-muted font-mono text-xs break-all">{c.publicKey}</p>
            <p className={`text-xs ${c.lastError ? 'text-warn' : 'text-muted'}`}>
              {c.lastError ??
                (c.lastFetchedAt
                  ? `Verified ${new Date(c.lastFetchedAt).toLocaleString()}`
                  : 'Not fetched yet')}
            </p>
          </li>
        ))}
        {channels.length === 0 ? <li className="text-muted text-sm">No channels yet.</li> : null}
      </ul>
      <form onSubmit={add} className="space-y-2">
        <h3 className="text-sm font-medium">Add a channel</h3>
        <label className="block text-xs">
          Channel address (https)
          <input
            className="input mt-1"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://example.org/catalog.json"
            required
          />
        </label>
        <label className="block text-xs">
          Channel public key
          <input
            className="input mt-1 font-mono"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder="43-character key from the publisher"
            required
          />
        </label>
        <button className="btn btn-primary" disabled={busy}>
          {busy ? 'Verifying…' : 'Subscribe'}
        </button>
        {msg ? (
          <p
            role={msg.ok ? 'status' : 'alert'}
            className={`text-sm ${msg.ok ? 'text-good' : 'text-bad'}`}
          >
            {msg.text}
          </p>
        ) : null}
        <p className="text-muted text-xs">
          Only subscribe to publishers you trust to list only music they are allowed to share.
          Entries without a license and source are ignored.
        </p>
      </form>
    </section>
  );
}
