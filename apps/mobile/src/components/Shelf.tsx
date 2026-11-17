import type { ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { CatalogTrack } from '@swarmplay/core';
import { useNav } from '../state/nav-store';
import { colors, glassThin, radius, space } from '../theme';
import { Cover } from './Cover';
import { CloseIcon, PauseIcon, PlayIcon } from './icons';

/** A titled, sideways-scrolling row of cards (the web's Shelf: "Liked songs", "Because you played …"). */
export function Shelf({
  title,
  onShowAll,
  children,
}: {
  title: string;
  onShowAll?: () => void;
  children: ReactNode;
}) {
  return (
    <View style={s.shelf}>
      <View style={s.head}>
        <Text style={s.title} accessibilityRole="header">
          {title}
        </Text>
        {onShowAll ? (
          <Pressable onPress={onShowAll} hitSlop={8} accessibilityRole="link">
            <Text style={s.all}>Show all</Text>
          </Pressable>
        ) : null}
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.row}>
        {children}
      </ScrollView>
    </View>
  );
}

/** A square card: cover, title, an honest subtitle; the round button plays, the card opens the song. */
export function TrackCard({
  track,
  subtitle,
  playing,
  onPlay,
  onDismiss,
}: {
  track: CatalogTrack;
  subtitle: string;
  playing: boolean;
  onPlay: () => void;
  onDismiss?: () => void;
}) {
  const push = useNav((n) => n.push);
  return (
    <Pressable
      onPress={() => push({ name: 'track', id: track.infohash })}
      style={s.card}
      accessibilityRole="button"
      accessibilityLabel={`${track.title} by ${track.artist}`}
    >
      <View>
        <Cover seed={track.sha256} size={150} />
        <Pressable
          onPress={onPlay}
          hitSlop={6}
          accessibilityLabel={playing ? `Pause ${track.title}` : `Play ${track.title}`}
          style={[glassThin, s.fab]}
        >
          {playing ? (
            <PauseIcon width={20} height={20} color={colors.fg} />
          ) : (
            <PlayIcon width={20} height={20} color={colors.fg} />
          )}
        </Pressable>
        {onDismiss ? (
          <Pressable
            onPress={onDismiss}
            hitSlop={6}
            accessibilityLabel={`Not interested in ${track.title}`}
            style={[glassThin, s.dismiss]}
          >
            <CloseIcon width={14} height={14} color={colors.fg} />
          </Pressable>
        ) : null}
      </View>
      <Text numberOfLines={1} style={s.cardTitle}>
        {track.title}
      </Text>
      <Text numberOfLines={2} style={s.cardSub}>
        {subtitle}
      </Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  shelf: { marginTop: space.xxl - 4 },
  head: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    marginBottom: space.md,
  },
  title: { color: colors.fg, fontSize: 22, fontWeight: '700', letterSpacing: -0.4 },
  all: { color: colors.accent, fontSize: 14, fontWeight: '500' },
  row: { gap: space.lg, paddingRight: space.lg },
  card: { width: 150 },
  fab: {
    position: 'absolute',
    left: 8,
    bottom: 8,
    width: 42,
    height: 42,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dismiss: {
    position: 'absolute',
    right: 8,
    top: 8,
    width: 28,
    height: 28,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardTitle: { color: colors.fg, fontSize: 14, fontWeight: '600', marginTop: space.sm },
  cardSub: { color: colors.muted, fontSize: 12, marginTop: 2, lineHeight: 16 },
});
