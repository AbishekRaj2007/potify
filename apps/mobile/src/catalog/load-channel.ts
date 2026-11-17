import { verifyManifest, type CatalogTrack, type SignedManifest } from '@swarmplay/core';

/**
 * Load one channel the same way the web app does (apps/web/src/lib/catalog/store.ts `update`):
 *  - fetch the signed manifest and verify it against the PINNED key; anything else is rejected;
 *  - never go back to an older version than the one already saved (rollback protection);
 *  - offline or failing: use the saved copy, which is verified again (a saved file is not trusted either).
 * Side effects (network, storage) are injected, so this is a pure, testable decision.
 */

export interface ChannelSource {
  manifestUrl: string;
  publicKey: string;
}

/** Where the last verified catalog is kept on the device (raw signed JSON). */
export interface SnapshotStore {
  read(): Promise<string | null>;
  write(json: string): Promise<void>;
}

export interface LoadedChannel {
  name: string;
  seq: number;
  tracks: CatalogTrack[];
  /** File hashes the channel blocks: never fetched, cached or shared, Nearby included (rule 5). */
  blocked: string[];
  /** Where the tracks came from this time. */
  from: 'network' | 'saved';
  /** A short, user-facing note when something went wrong but a saved copy could still be shown. */
  notice: string | null;
}

export type LoadResult = { ok: true; value: LoadedChannel } | { ok: false; message: string };

export interface LoadDeps {
  fetchFn: typeof fetch;
  store: SnapshotStore;
  timeoutMs: number;
  signal?: AbortSignal;
}

async function fetchSigned(url: string, deps: LoadDeps): Promise<unknown> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), deps.timeoutMs);
  const onAbort = () => ctl.abort();
  deps.signal?.addEventListener('abort', onAbort);
  try {
    const res = await deps.fetchFn(url, {
      signal: ctl.signal,
      headers: { accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
    deps.signal?.removeEventListener('abort', onAbort);
  }
}

async function verifySaved(source: ChannelSource, store: SnapshotStore) {
  const json = await store.read().catch(() => null);
  if (!json) return null;
  try {
    const raw: unknown = JSON.parse(json);
    const v = await verifyManifest(raw, source.publicKey);
    return v.ok ? v.value : null;
  } catch {
    return null; // a corrupt saved copy is simply ignored
  }
}

export async function loadChannel(source: ChannelSource, deps: LoadDeps): Promise<LoadResult> {
  const saved = await verifySaved(source, deps.store);
  const fromSaved = (notice: string): LoadResult =>
    saved
      ? {
          ok: true,
          value: {
            name: saved.manifest.channel.name,
            seq: saved.manifest.seq,
            tracks: saved.tracks,
            blocked: [...saved.blocked],
            from: 'saved',
            notice,
          },
        }
      : { ok: false, message: notice };

  let raw: unknown;
  try {
    raw = await fetchSigned(source.manifestUrl, deps);
  } catch (e) {
    const why = e instanceof Error && e.name !== 'AbortError' ? ` (${e.message})` : '';
    return fromSaved(
      saved
        ? `Could not reach the channel${why}. Showing the saved copy.`
        : `Could not reach the channel${why}. Check your connection and try again.`,
    );
  }

  const v = await verifyManifest(raw, source.publicKey);
  if (!v.ok)
    return fromSaved(`The catalog failed its signature check and was ignored: ${v.error.message}`);
  if (saved && v.value.manifest.seq < saved.manifest.seq)
    return fromSaved('Ignored an older version of the catalog (possible rollback).');

  await deps.store.write(JSON.stringify(raw as SignedManifest)).catch(() => undefined);
  return {
    ok: true,
    value: {
      name: v.value.manifest.channel.name,
      seq: v.value.manifest.seq,
      tracks: v.value.tracks,
      blocked: [...v.value.blocked],
      from: 'network',
      notice: null,
    },
  };
}
