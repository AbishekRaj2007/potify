import { useCallback, type ReactElement } from 'react';
import { Alert, FlatList, RefreshControl, StyleSheet, Text } from 'react-native';
import { useActiveTrack } from 'react-native-track-player';
import type { CatalogTrack } from '@swarmplay/core';
import { playFrom } from '../player/player';
import { isPlayable } from '../state/catalog-store';
import { localPathOf, useOffline } from '../state/offline-store';
import { useToast } from '../state/toast-store';
import { colors, space } from '../theme';
import { TrackRow } from './TrackRow';

/**
 * A list of songs: tap plays (the rest of the list becomes the queue), long-press saves or removes it offline.
 * Shared by Home, Search and Offline so the three behave the same, like the web's TrackList.
 */
export function TrackList({
  tracks,
  empty,
  header,
  refreshing,
  onRefresh,
}: {
  tracks: CatalogTrack[];
  empty: string;
  header?: ReactElement;
  refreshing?: boolean;
  onRefresh?: () => void;
}) {
  const active = useActiveTrack();
  const saved = useOffline((s) => s.saved);
  const toast = useToast((s) => s.show);

  const play = useCallback(
    async (t: CatalogTrack) => {
      const ok = await playFrom(tracks, t.id, localPathOf).catch(() => false);
      if (!ok) toast('This song cannot play yet: it has no hosted copy.', 'error');
    },
    [tracks, toast],
  );

  const offlineMenu = useCallback(
    (t: CatalogTrack) => {
      const { saved: isSaved, save, remove } = useOffline.getState();
      if (isSaved[t.infohash]) {
        Alert.alert(t.title, 'Remove the saved copy from this phone?', [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Remove', style: 'destructive', onPress: () => void remove(t.infohash) },
        ]);
        return;
      }
      const mb = Math.round(t.sizeBytes / 1024 / 1024);
      Alert.alert(t.title, `Save for offline listening? (${mb} MB)`, [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Save',
          onPress: () => {
            toast(`Saving "${t.title}"…`);
            void save(t).then((r) =>
              r.ok
                ? toast(`"${t.title}" is saved for offline listening.`, 'success')
                : r.message && toast(r.message, 'error'),
            );
          },
        },
      ]);
    },
    [toast],
  );

  return (
    <FlatList
      data={tracks}
      keyExtractor={(t) => t.id}
      contentContainerStyle={s.content}
      ListHeaderComponent={header}
      ListEmptyComponent={<Text style={s.empty}>{empty}</Text>}
      refreshControl={
        onRefresh ? (
          <RefreshControl
            refreshing={Boolean(refreshing)}
            onRefresh={onRefresh}
            tintColor={colors.accent}
          />
        ) : undefined
      }
      renderItem={({ item }) => (
        <TrackRow
          track={item}
          current={active?.id === item.infohash}
          playable={isPlayable(item) || Boolean(saved[item.infohash])}
          offline={Boolean(saved[item.infohash])}
          onPress={() => void play(item)}
          onLongPress={() => offlineMenu(item)}
        />
      )}
    />
  );
}

const s = StyleSheet.create({
  // room at the bottom for the floating player and tab bar
  content: { paddingHorizontal: space.lg, paddingBottom: 190 },
  empty: { color: colors.muted, textAlign: 'center', paddingVertical: 40, lineHeight: 20 },
});
