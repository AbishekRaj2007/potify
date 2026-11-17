import { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { CatalogTrack } from '@swarmplay/core';
import { colors, radius, space } from '../theme';
import { Cover } from './Cover';
import { HeartButton } from './HeartButton';
import { CheckIcon } from './icons';

export const fmtTime = (s: number) =>
  s > 0 ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '–';

/**
 * One song, as in the web's TrackList at phone width: cover, title + artist (red while playing), saved/FLAC badge,
 * heart and length. Tap plays; long-press opens the song page (save offline, license, source).
 */
export const TrackRow = memo(function TrackRow({
  track,
  current,
  playable,
  offline,
  note,
  onPress,
  onLongPress,
}: {
  track: CatalogTrack;
  current: boolean;
  playable: boolean;
  offline: boolean;
  /** Extra line after the artist, e.g. "shared by 2 people" or "not hosted yet". */
  note?: string;
  onPress: () => void;
  onLongPress?: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      accessibilityRole="button"
      accessibilityLabel={`Play ${track.title} by ${track.artist}`}
      accessibilityHint="Long-press for details"
      accessibilityState={{ disabled: !playable, selected: current }}
      style={({ pressed }) => [s.row, pressed && s.pressed]}
    >
      <View style={!playable && s.dim}>
        <Cover seed={track.sha256} size={48} />
      </View>
      <View style={[s.text, !playable && s.dim]}>
        <Text numberOfLines={1} style={[s.title, current && s.current]}>
          {track.title}
        </Text>
        <Text numberOfLines={1} style={s.artist}>
          {track.artist}
          {note ? ` · ${note}` : ''}
        </Text>
      </View>
      {offline ? (
        <CheckIcon width={16} height={16} color={colors.good} accessibilityLabel="Saved offline" />
      ) : track.format === 'flac' ? (
        <Text style={s.badge}>FLAC</Text>
      ) : null}
      <HeartButton track={track} size={18} />
      <Text style={s.time}>{fmtTime(track.durationS)}</Text>
    </Pressable>
  );
});

const s = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.sm,
    paddingVertical: space.sm,
    borderRadius: radius.md,
  },
  pressed: { backgroundColor: colors.surface },
  dim: { opacity: 0.45 },
  text: { flex: 1, minWidth: 0 },
  title: { color: colors.fg, fontSize: 15, fontWeight: '500' },
  current: { color: colors.accent },
  artist: { color: colors.muted, fontSize: 13, marginTop: 2 },
  badge: {
    color: colors.muted,
    fontSize: 10,
    fontWeight: '700',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 4,
    paddingHorizontal: 4,
    paddingVertical: 1,
    letterSpacing: 0.5,
  },
  time: {
    color: colors.muted,
    fontSize: 13,
    fontVariant: ['tabular-nums'],
    minWidth: 34,
    textAlign: 'right',
  },
});
