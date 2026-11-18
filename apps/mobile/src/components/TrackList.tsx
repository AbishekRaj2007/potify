import { useCallback, type ReactElement } from 'react';
import { FlatList, RefreshControl, StyleSheet, Text } from 'react-native';
import type { CatalogTrack } from '@swarmplay/core';
import { playSong } from '../player/play-song';
import { currentTrack, usePlayer } from '../player/player-store';
import { usePlayable } from '../state/library';
import { useNav } from '../state/nav-store';
import { useNearby } from '../state/nearby-store';
import { useOffline } from '../state/offline-store';
import { colors, space } from '../theme';
import { TrackRow } from './TrackRow';

/**
 * A list of songs (the web's TrackList): tap plays (the rest of the list becomes the queue), long-press opens the
 * song page. Shared by every screen so they all behave the same.
 */
export function TrackList({
  tracks,
  empty,
  header,
  refreshing,
  onRefresh,
}: {
  tracks: CatalogTrack[];
  empty: string | ReactElement;
  header?: ReactElement;
  refreshing?: boolean;
  onRefresh?: () => void;
}) {
  const active = usePlayer(currentTrack);
  const saved = useOffline((s) => s.saved);
  const sharers = useNearby((s) => s.sharers);
  const playable = usePlayable();
  const push = useNav((n) => n.push);

  const play = useCallback((t: CatalogTrack) => void playSong(tracks, t), [tracks]);

  return (
    <FlatList
      data={tracks}
      keyExtractor={(t) => t.infohash}
      contentContainerStyle={s.content}
      ListHeaderComponent={header}
      ListEmptyComponent={typeof empty === 'string' ? <Text style={s.empty}>{empty}</Text> : empty}
      refreshControl={
        onRefresh ? (
          <RefreshControl
            refreshing={Boolean(refreshing)}
            onRefresh={onRefresh}
            tintColor={colors.accent}
          />
        ) : undefined
      }
      renderItem={({ item }) => {
        const n = sharers[item.infohash] ?? 0;
        const can = playable(item);
        return (
          <TrackRow
            track={item}
            current={active?.id === item.infohash}
            playable={can}
            offline={Boolean(saved[item.infohash])}
            note={!can ? 'not available right now' : n > 1 ? `shared by ${n} people` : undefined}
            onPress={() => play(item)}
            onLongPress={() => push({ name: 'track', id: item.infohash })}
          />
        );
      }}
    />
  );
}

const s = StyleSheet.create({
  // room at the bottom for the floating player and tab bar
  content: { paddingHorizontal: space.lg, paddingBottom: 200 },
  empty: { color: colors.muted, textAlign: 'center', paddingVertical: 40, lineHeight: 20 },
});
