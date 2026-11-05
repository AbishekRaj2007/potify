'use client';
import { useEffect, useMemo, useState } from 'react';
import { recommend } from '@swarmplay/core';
import { useCatalog } from '../catalog/store';
import { toCatalogTrack, useLocalLibrary } from '../music/local-library';
import { useLocalTracks } from '@/components/use-local-tracks';
import { buildPool, type Pooled } from './pool';
import { loadSignals } from './signals';

export type HomeSection = recommend.Section<Pooled>;

/**
 * The Home shelves, computed on this device. The history is read once when the page opens (so a shelf never reshuffles
 * under your cursor while a song plays) and the shelves are rebuilt whenever the songs on offer change. Plays and likes
 * made since show up the next time Home opens.
 */
export function useRecommendations(): {
  ready: boolean;
  signalCount: number;
  sections: HomeSection[];
} {
  const catalogReady = useCatalog((s) => s.ready);
  const catalog = useCatalog((s) => s.tracks);
  const nearby = useCatalog((s) => s.nearbyTracks);
  const publicTracks = useCatalog((s) => s.publicTracks);
  const sharers = useCatalog((s) => s.sharers);
  const library = useLocalLibrary((s) => s.tracks);
  const { local, ready: localReady } = useLocalTracks();

  const mine = useMemo(() => library.map(toCatalogTrack), [library]);
  const onDevice = useMemo(
    () => new Set(local.filter((l) => l.complete).map((l) => l.infohash)),
    [local],
  );
  const pool = useMemo(
    () => buildPool({ mine, catalog, nearby, publicTracks, sharers, onDevice }),
    [mine, catalog, nearby, publicTracks, sharers, onDevice],
  );

  const [signals, setSignals] = useState<recommend.Signal[] | null>(null);
  const [now, setNow] = useState(0);
  useEffect(() => {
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
  }, []);

  const sections = useMemo(
    () => (signals ? recommend.buildSections(pool, recommend.buildProfile(signals, now), now) : []),
    [pool, signals, now],
  );
  return {
    ready: catalogReady && localReady && signals !== null,
    signalCount: signals?.length ?? 0,
    sections,
  };
}
