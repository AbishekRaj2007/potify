'use client';
import { useEffect, useState } from 'react';
import { MIN_CACHE_BYTES, type Settings } from '@swarmplay/core';
import { getServices } from '@/lib/p2p/services';
import { useSettings } from '@/lib/p2p/settings-store';
import { useNotices } from '@/lib/presence/network-store';
import { ChannelsSection } from './ChannelsSection';
import { StorageBar } from './StorageBar';
import { notifyCacheChanged } from './use-local-tracks';

const MB = 1024 * 1024;
const GB = 1024 * MB;

export function SettingsForm() {
  const { settings, loaded, load } = useSettings();
  const push = useNotices((s) => s.push);
  const [persisted, setPersisted] = useState<boolean | null>(null);
  useEffect(() => {
    void load();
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
      if (!confirm('Remove ALL songs from this device, including those saved for offline?')) return;
      await svc.cache.clearAll();
    } else {
      await svc.cache.clearCache();
    }
    notifyCacheChanged();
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

      <section className="card space-y-4">
        <h2 className="font-medium">Storage</h2>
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

      <section className="card space-y-4">
        <h2 className="font-medium">Help the network</h2>
        <label className="flex items-start gap-3 text-sm">
          <input
            type="checkbox"
            className="accent-accent mt-1 h-4 w-4"
            checked={settings.helpNetwork}
            onChange={(e) => void save({ helpNetwork: e.target.checked })}
          />
          <span>
            Share songs with other listeners while this tab is open.
            <br />
            <span className="text-muted text-xs">
              Off by default when your device asks to save data. Tabs in the background stop
              sharing.
            </span>
          </span>
        </label>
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

      <section className="card space-y-3">
        <h2 className="font-medium">Reset</h2>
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
