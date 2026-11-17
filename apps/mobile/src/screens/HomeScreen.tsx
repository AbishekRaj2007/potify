import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { recommend, type CatalogTrack } from '@swarmplay/core';
import { Shelf, TrackCard } from '../components/Shelf';
import { TrackList } from '../components/TrackList';
import { UpdateBanner } from '../components/UpdateBanner';
import { Button, Card } from '../components/ui';
import { playSong } from '../player/play-song';
import { currentTrack, usePlayer } from '../player/player-store';
import { useCatalog } from '../state/catalog-store';
import { useAllTracks, usePlayable } from '../state/library';
import { useNav } from '../state/nav-store';
import { useNearby } from '../state/nearby-store';
import { useOffline } from '../state/offline-store';
import { recentlyPlayed, toSignals, useTaste } from '../state/taste-store';
import { colors, space, type } from '../theme';

export const greeting = (hour: number) =>
  hour < 5
    ? 'Good evening'
    : hour < 12
      ? 'Good morning'
      : hour < 18
        ? 'Good afternoon'
        : 'Good evening';

/**
 * Home, as on the web: a greeting, a welcome card for new listeners, then shelves (liked songs, recently played,
 * suggestions computed on this phone with the honest "why" line) and the whole library below.
 */
export function HomeScreen() {
  const all = useAllTracks();
  const playable = usePlayable();
  const { status, notice, load } = useCatalog();
  const { likes, plays, feedback } = useTaste();
  const saved = useOffline((s) => s.saved);
  const sharers = useNearby((s) => s.sharers);
  const lobby = useNearby((s) => s.status);
  const active = usePlayer(currentTrack);
  const go = useNav((n) => n.go);
  const [hideWelcome, setHideWelcome] = useState(false);
  // History is read once per visit (like the web), so shelves don't reshuffle while a song plays.
  const [now] = useState(() => Date.now());
  const ready = useTaste((t) => t.ready);
  const [snapshot, setSnapshot] = useState<Parameters<typeof toSignals>[0] | null>(null);
  useEffect(() => {
    if (ready && !snapshot) setSnapshot({ likes, plays, feedback }); // once the saved history has loaded
  }, [ready, snapshot, likes, plays, feedback]);

  const available = useMemo(() => all.filter(playable), [all, playable]);
  const liked = useMemo(
    () =>
      Object.values(likes)
        .sort((a, b) => b.at - a.at)
        .map((l) => l.track),
    [likes],
  );
  const recent = useMemo(() => {
    const byId = new Map(all.map((t) => [t.infohash, t]));
    return recentlyPlayed(plays)
      .flatMap((h) => byId.get(h) ?? [])
      .slice(0, 12);
  }, [all, plays]);
  const sections = useMemo(() => {
    const profile = recommend.buildProfile(
      toSignals(snapshot ?? { likes: {}, plays: [], feedback: [] }),
      now,
    );
    const pool = available.map((t) => ({
      ...t,
      sharers: sharers[t.infohash] ?? 0,
      onDevice: Boolean(saved[t.infohash]),
    }));
    return recommend.buildSections(pool, profile, now);
  }, [available, sharers, saved, snapshot, now]);

  const isNew = plays.length === 0 && liked.length === 0;
  const card = (t: CatalogTrack, subtitle: string, list: CatalogTrack[], dismiss?: boolean) => (
    <TrackCard
      key={t.infohash}
      track={t}
      subtitle={subtitle}
      playing={active?.id === t.infohash && !usePlayer.getState().paused}
      onPlay={() =>
        active?.id === t.infohash ? usePlayer.getState().toggle() : void playSong(list, t)
      }
      onDismiss={dismiss ? () => useTaste.getState().logFeedback(t, 'hide') : undefined}
    />
  );

  const header = (
    <View>
      <UpdateBanner />
      {isNew && !hideWelcome ? (
        <Card strong style={s.welcome}>
          <Text style={s.welcomeTitle}>Welcome. Find music near you?</Text>
          <Text style={type.small}>
            Join the Nearby lobby to play what people on your wifi share, straight from their
            devices. No account, no upload, no hosting.
          </Text>
          <View style={s.row}>
            <Button primary label="Open Nearby" onPress={() => go('nearby')} />
            <Button label="Skip for now" onPress={() => setHideWelcome(true)} />
          </View>
        </Card>
      ) : null}
      <Text style={[type.hero, s.greeting]}>{greeting(new Date().getHours())}</Text>
      {notice ? <Text style={s.notice}>{notice}</Text> : null}
      {liked.length > 0 ? (
        <Shelf title="Liked songs" onShowAll={() => useNav.getState().push({ name: 'liked' })}>
          {liked.slice(0, 12).map((t) => card(t, t.artist, liked))}
        </Shelf>
      ) : null}
      {recent.length > 1 ? (
        <Shelf title="Recently played">{recent.map((t) => card(t, t.artist, recent))}</Shelf>
      ) : null}
      {sections.map((sec) => {
        const list = sec.items.map((i) => i.item);
        return (
          <Shelf key={sec.id} title={sec.title}>
            {sec.items.map((i) => card(i.item, i.reason || i.item.artist, list, true))}
          </Shelf>
        );
      })}
      <Text style={[type.heading, s.libraryTitle]}>Library</Text>
    </View>
  );

  return (
    <TrackList
      tracks={all}
      header={header}
      refreshing={status === 'loading'}
      onRefresh={() => void load()}
      empty={
        <Card style={s.empty}>
          <Text style={s.emptyTitle}>Nothing to play yet</Text>
          <Text style={[type.small, { textAlign: 'center' }]}>
            {status === 'loading'
              ? 'Loading the catalog…'
              : lobby === 'on'
                ? 'Nobody on this network is sharing songs yet.'
                : 'The channel has no hosted songs yet. Join Nearby to play what people on your wifi share.'}
          </Text>
          {lobby !== 'on' ? (
            <Button primary small center label="Open Nearby" onPress={() => go('nearby')} />
          ) : null}
        </Card>
      }
    />
  );
}

const s = StyleSheet.create({
  welcome: { gap: space.md, marginBottom: space.xl },
  welcomeTitle: { color: colors.fg, fontSize: 24, fontWeight: '800', letterSpacing: -0.5 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: space.md, marginTop: space.xs },
  greeting: { marginTop: space.sm },
  notice: { color: colors.warn, fontSize: 13, marginTop: space.sm },
  libraryTitle: { marginTop: space.xxl, marginBottom: space.sm },
  empty: { alignItems: 'center', gap: space.md, paddingVertical: space.xxl },
  emptyTitle: { color: colors.fg, fontSize: 22, fontWeight: '700' },
});
