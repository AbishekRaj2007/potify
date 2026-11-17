import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useActiveTrack, useIsPlaying, useProgress } from 'react-native-track-player';
import { next, previous, togglePlay } from '../player/player';
import type { PlayerTrack } from '../player/source';
import { colors, radius, space } from '../theme';
import { Cover } from './Cover';
import { PauseIcon, PlayIcon, SkipBackIcon, SkipForwardIcon } from './icons';

const FROM = { cache: 'from your device', http: 'from the web seed' } as const;

/** The floating player bar (the web's NowPlayingBar at phone width): cover, title, source, controls, progress. */
export function NowPlayingBar() {
  const track = useActiveTrack() as (PlayerTrack & { [k: string]: unknown }) | undefined;
  const { playing, bufferingDuringPlay } = useIsPlaying();
  const { position, duration } = useProgress(500);
  if (!track) return null;
  const pct = duration > 0 ? Math.min(1, position / duration) : 0;

  return (
    <View style={s.bar} accessibilityRole="toolbar" accessibilityLabel="Player">
      <View style={s.row}>
        {/* the infohash seeds the same gradient the list shows (sha256 is not on the native track) */}
        <Cover seed={String(track.id)} size={42} />
        <View style={s.text}>
          <Text numberOfLines={1} style={s.title}>
            {track.title}
          </Text>
          <Text numberOfLines={1} style={s.sub}>
            {bufferingDuringPlay ? 'Loading…' : `${track.artist} · ${FROM[track.from] ?? ''}`}
          </Text>
        </View>
        <Pressable
          onPress={() => void previous()}
          hitSlop={8}
          accessibilityLabel="Previous"
          style={s.btn}
        >
          <SkipBackIcon width={22} height={22} color={colors.fg} />
        </Pressable>
        <Pressable
          onPress={() => void togglePlay()}
          hitSlop={8}
          accessibilityLabel={playing ? 'Pause' : 'Play'}
          style={s.play}
        >
          {playing ? (
            <PauseIcon width={22} height={22} color="#000" />
          ) : (
            <PlayIcon width={22} height={22} color="#000" />
          )}
        </Pressable>
        <Pressable onPress={() => void next()} hitSlop={8} accessibilityLabel="Next" style={s.btn}>
          <SkipForwardIcon width={22} height={22} color={colors.fg} />
        </Pressable>
      </View>
      <View style={s.track}>
        <View style={[s.fill, { width: `${pct * 100}%` }]} />
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  bar: {
    marginHorizontal: space.md,
    marginBottom: space.sm,
    padding: space.sm,
    paddingBottom: space.sm + 2,
    borderRadius: radius.lg,
    backgroundColor: colors.glassStrong,
    borderWidth: 1,
    borderColor: colors.glassBorder,
    boxShadow: '0 12px 44px rgba(0, 0, 0, 0.5)',
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  text: { flex: 1, minWidth: 0, marginLeft: 2 },
  title: { color: colors.fg, fontSize: 14, fontWeight: '600' },
  sub: { color: colors.muted, fontSize: 12, marginTop: 1 },
  btn: { padding: 6 },
  play: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: colors.fg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  track: {
    height: 3,
    borderRadius: 2,
    backgroundColor: colors.surface2,
    marginTop: space.sm,
    marginHorizontal: 4,
    overflow: 'hidden',
  },
  fill: { height: 3, backgroundColor: colors.accent },
});
