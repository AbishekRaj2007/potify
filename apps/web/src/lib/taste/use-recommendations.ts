'use client';
import { useEffect, useMemo, useState } from 'react';
import { recommend, type LocalTrack } from '@swarmplay/core';
import { useCatalog } from '../catalog/store';
import { toCatalogTrack, useLocalLibrary } from '../music/local-library';
import { idbAll } from '../p2p/idb';
import { buildPool, type Pooled } from './pool';
import { useTastePrefs } from './prefs';
import { loadSignals } from './signals';

export type HomeSection = recommend.Section<Pooled>;

/**
 * The Home shelves, computed on this device. The history is read once when the page opens (so a shelf never reshuffles
 * under your cursor while a song plays) and the shelves are rebuilt whenever the songs on offer change. Plays and likes
 * made since show up the next time Home opens.
 */
export function useRecommendations(): {
  ready: boolean;
  enabled: boolean;
  signalCount: number;
  sections: HomeSection[];
} {
  const catalogReady = useCatalog((s) => s.ready);
  const catalog = useCatalog((s) => s.tracks);
  const nearby = useCatalog((s) => s.nearbyTracks);
  const publicTracks = useCatalog((s) => s.publicTracks);
  const sharers = useCatalog((s) => s.sharers);
  const library = useLocalLibrary((s) => s.tracks);
  // Which songs are saved on this device, read straight from the cache index. (Asking the cache service instead would
  // make Home wait for the whole P2P stack to start, just to know a small boost.)
  const [saved, setSaved] = useState<ReadonlySet<string> | null>(null);
  useEffect(() => {
    void idbAll<LocalTrack>('local_tracks')
      .catch(() => [] as LocalTrack[])
      .then((rows) => setSaved(new Set(rows.filter((l) => l.complete).map((l) => l.infohash))));
  }, []);

  const mine = useMemo(() => library.map(toCatalogTrack), [library]);
  const onDevice = useMemo(() => saved ?? new Set<string>(), [saved]);
  const pool = useMemo(
    () => buildPool({ mine, catalog, nearby, publicTracks, sharers, onDevice }),
    [mine, catalog, nearby, publicTracks, sharers, onDevice],
  );

  const enabled = useTastePrefs((s) => s.enabled);
  const prefsLoaded = useTastePrefs((s) => s.loaded);
  useEffect(() => void useTastePrefs.getState().load(), []);

  const [signals, setSignals] = useState<recommend.Signal[] | null>(null);
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (!prefsLoaded || !enabled) return;
    let live = true;
    const byHash = new Map(pool.map((t) => [t.infohash, t]));
    void loadSignals((h) => byHash.get(h)).then((s) => {
      if (!live) return;
      setSignals(s);
      setNow(Date.now());
    });
    return () => {
      live = false;
    };
    // read once per visit: rebuilding the signals on every catalog change would reshuffle the shelves while listening
  }, [prefsLoaded, enabled]);

  const sections = useMemo(
    () =>
      enabled && signals
        ? recommend.buildSections(pool, recommend.buildProfile(signals, now), now)
        : [],
    [pool, signals, now, enabled],
  );
  return {
    ready: catalogReady && saved !== null && prefsLoaded && (!enabled || signals !== null),
    enabled,
    signalCount: enabled ? (signals?.length ?? 0) : 0,
    sections,
  };
}
