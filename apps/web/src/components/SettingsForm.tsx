'use client';
import { useEffect, useState } from 'react';
import { MAX_CROSSFADE_S, MIN_CACHE_BYTES, type Settings } from '@swarmplay/core';
import { getServices } from '@/lib/p2p/services';
import { wipeLibraryData } from '@/lib/p2p/wipe';
import { resetTaste, useTastePrefs } from '@/lib/taste/prefs';
import { useSettings } from '@/lib/p2p/settings-store';
import { useNotices } from '@/lib/presence/network-store';
import { ChannelsSection } from './ChannelsSection';
import { StorageBar } from './StorageBar';
import { Toggle } from './Toggle';
import { notifyCacheChanged } from './use-local-tracks';

const MB = 1024 * 1024;
const GB = 1024 * MB;

export function SettingsForm() {
  const { settings, loaded, load } = useSettings();
  const push = useNotices((s) => s.push);
  const taste = useTastePrefs();
  const [persisted, setPersisted] = useState<boolean | null>(null);
  useEffect(() => {
    void load();
    void useTastePrefs.getState().load();
    void navigator.storage?.persisted?.().then(setPersisted);
  }, [load]);

  async function save(patch: Partial<Settings>) {
    const svc = await getServices();
    const r = await svc.applySettings(patch);
    if (!r.ok) push('error', r.message ?? 'Could not apply that setting.');
    notifyCacheChanged();
  }

  async function clear(all: boolean) {
    const svc = await getServices();
    if (all) {
      if (
        !confirm(
          'Remove everything from this device? Saved songs, covers, your music folder list, songs you share, your listening history and liked songs, people you saw on Nearby and the wishlist. Settings and your sharing identity are kept.',
        )
      )
        return;
      await svc.cache.clearAll();
      await wipeLibraryData();
    } else {
      await svc.cache.clearCache();
    }
    notifyCacheChanged();
    // The catalog, folder and publisher lists live in memory too: start from a clean page.
    if (all) return location.reload();
    push(
      'success',
      all
        ? 'Everything was removed from this device.'
        : 'Cleared the cache. Offline songs were kept.',
    );
  }

  if (!loaded) return <p className="text-muted">Loading…</p>;

  return (
    <div className="max-w-xl space-y-6">
      <StorageBar />

      <ChannelsSection />

      <section className="glass space-y-4 rounded-[22px] p-5">
        <h2 className="text-xl font-bold tracking-tight">Storage</h2>
        <label className="block text-sm">
          Maximum cache size: <strong>{Math.round(settings.maxCacheBytes / MB)} MB</strong>
          <input
            type="range"
            className="accent-accent mt-2 w-full"
            min={MIN_CACHE_BYTES / MB}
            max={5000}
            step={50}
            value={Math.round(settings.maxCacheBytes / MB)}
            onChange={(e) => void save({ maxCacheBytes: Number(e.target.value) * MB })}
          />
          <span className="text-muted text-xs">
            Minimum 100 MB. The browser may allow less than this; we never use more than half of
            what it offers.
          </span>
        </label>
        <label className="block text-sm">
          Donate storage to the network: <strong>{Math.round(settings.donateBytes / MB)} MB</strong>
          <input
            type="range"
            className="accent-accent mt-2 w-full"
            min={0}
            max={Math.round(settings.maxCacheBytes / MB)}
            step={50}
            value={Math.round(settings.donateBytes / MB)}
            onChange={(e) => void save({ donateBytes: Number(e.target.value) * MB })}
          />
          <span className="text-muted text-xs">
            Songs other listeners need may be saved here automatically so they stay available. Your
            own songs are never evicted for this.
          </span>
        </label>
        <label className="block text-sm">
          Which songs go first when space runs out?
          <select
            className="input mt-1"
            value={settings.evictionPolicy}
            onChange={(e) =>
              void save({ evictionPolicy: e.target.value as Settings['evictionPolicy'] })
            }
          >
            <option value="scored">Smart: keep recent, often played and rare songs</option>
            <option value="lru">Oldest played first</option>
          </select>
        </label>
        <p className="text-muted text-xs">
          Persistent storage:{' '}
          {persisted === null ? 'unknown' : persisted ? 'granted' : 'not granted'}. We ask the
          browser to keep your offline songs the first time you save one, so they are not cleared
          when the device is low on space.
        </p>
      </section>

      <section className="glass space-y-4 rounded-[22px] p-5">
        <h2 className="text-xl font-bold tracking-tight">Help the network</h2>
        <Toggle
          checked={settings.helpNetwork}
          onChange={(v) => void save({ helpNetwork: v })}
          hint="Off by default when your device asks to save data. Tabs in the background stop sharing."
        >
          Share songs with other listeners while this tab is open
        </Toggle>
        <label className="block text-sm">
          Monthly upload limit:{' '}
          <strong>{(settings.monthlyUploadCapBytes / GB).toFixed(1)} GB</strong>
          <input
            type="range"
            className="accent-accent mt-2 w-full"
            min={0}
            max={50}
            step={0.5}
            value={settings.monthlyUploadCapBytes / GB}
            onChange={(e) =>
              void save({ monthlyUploadCapBytes: Math.round(Number(e.target.value) * GB) })
            }
          />
        </label>
        <label className="block text-sm">
          Maximum upload speed:{' '}
          <strong>{(settings.maxUploadBytesPerSec / MB).toFixed(1)} MB/s</strong>
          <input
            type="range"
            className="accent-accent mt-2 w-full"
            min={0.1}
            max={10}
            step={0.1}
            value={settings.maxUploadBytesPerSec / MB}
            onChange={(e) =>
              void save({ maxUploadBytesPerSec: Math.round(Number(e.target.value) * MB) })
            }
          />
        </label>
        <p className="text-muted text-xs">
          Privacy: peer-to-peer sharing over WebRTC lets the listeners you connect to see your IP
          address. Only songs from this catalog are ever shared. Turn sharing off above if you do
          not want that.
        </p>
      </section>

      <section className="glass space-y-3 rounded-[22px] p-5">
        <h2 className="text-xl font-bold tracking-tight">Playback</h2>
        <Toggle
          checked={settings.predictivePrefetch}
          onChange={(v) => void save({ predictivePrefetch: v })}
          hint="Learns on this device which song you usually play next and loads its first seconds early, so it starts instantly. Only on Wi-Fi or other unmetered connections, never with data saver on."
        >
          Get the song I usually play next ready
        </Toggle>
        <Toggle
          checked={settings.normalizeVolume}
          onChange={(v) => void save({ normalizeVolume: v })}
          hint="Turns loud songs down to a common level, using the loudness the publisher measured. Quiet songs are never boosted, and songs without a measurement play as they are."
        >
          Even out volume between songs
        </Toggle>
        <Toggle
          checked={settings.gapless}
          onChange={(v) => void save({ gapless: v })}
          hint="Loads the next song in the last 15 seconds of this one (5 seconds with data saver or on mobile data), so it starts the moment this one ends. If you stop listening right then, that song was downloaded (and kept in your cache) without being played."
        >
          No gap between songs
        </Toggle>
        <label className="block text-sm">
          Crossfade between songs:{' '}
          <strong>{settings.crossfadeS === 0 ? 'off' : `${settings.crossfadeS} s`}</strong>
          <input
            type="range"
            className="accent-accent mt-2 w-full"
            min={0}
            max={MAX_CROSSFADE_S}
            step={1}
            value={settings.crossfadeS}
            onChange={(e) => void save({ crossfadeS: Number(e.target.value) })}
          />
          <span className="text-muted mt-1 block text-xs">
            The next song starts while this one fades out. Not used for repeat-one, at the end of
            the queue, or when the sleep timer stops at the end of a song.
          </span>
        </label>
      </section>

      <section className="glass space-y-3 rounded-[22px] p-5">
        <h2 className="text-xl font-bold tracking-tight">Recommendations</h2>
        <Toggle
          checked={taste.enabled}
          onChange={(v) => void taste.setEnabled(v)}
          hint="Home suggests songs from what you play and like. It is worked out on this device from your own history; nothing about your listening is sent anywhere."
        >
          Suggest songs on Home
        </Toggle>
        <div className="flex flex-wrap items-center gap-3">
          <button
            className="btn"
            onClick={() =>
              void resetTaste().then(() =>
                push('success', 'Home forgot your plays and skips. Liked songs were kept.'),
              )
            }
          >
            Reset what Home learned
          </button>
          <span className="text-muted text-xs">
            Forgets plays, skips and &quot;not interested&quot;. Liked songs are kept.
          </span>
        </div>
      </section>

      <section className="glass space-y-3 rounded-[22px] p-5">
        <h2 className="text-xl font-bold tracking-tight">Reset</h2>
        <div className="flex flex-wrap gap-2">
          <button className="btn" onClick={() => void clear(false)}>
            Clear cache
          </button>
          <button className="btn text-bad" onClick={() => void clear(true)}>
            Clear everything
          </button>
        </div>
      </section>
    </div>
  );
}
