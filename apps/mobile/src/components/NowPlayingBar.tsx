import { Pressable, StyleSheet, Text, View } from 'react-native';
import { currentCatalogTrack, currentTrack, usePlayer } from '../player/player-store';
import { useNav } from '../state/nav-store';
import { colors, glassStrong, radius, space } from '../theme';
import { Cover } from './Cover';
import { NoteIcon, PauseIcon, PlayIcon, SkipForwardIcon } from './icons';

const FROM = {
  cache: 'from your device',
  http: 'from the web seed',
  peer: 'from a nearby peer',
} as const;

const fmt = (s: number) =>
  Number.isFinite(s) && s > 0
    ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
    : '0:00';

/**
 * The web's player bar at phone width, always on screen: an inner panel with the cover, title (or "Pick a song to
 * start listening"), times and progress; a big round play button and next beside it. Tapping the song opens it.
 */
export function NowPlayingBar() {
  const track = usePlayer(currentTrack);
  const song = usePlayer(currentCatalogTrack);
  const { paused, buffering, position, duration, toggle, next } = usePlayer();
  const push = useNav((n) => n.push);
  const playing = Boolean(track) && !paused;
  const pct = duration > 0 ? Math.min(1, position / duration) : 0;

  return (
    <View style={[glassStrong, s.bar]} accessibilityLabel="Player">
      <Pressable
        style={s.inner}
        disabled={!song}
        onPress={() => song && push({ name: 'track', id: song.infohash })}
        accessibilityLabel={song ? `Open ${song.title}` : undefined}
      >
        {track ? (
          <Cover seed={track.sha256} size={44} />
        ) : (
          <View style={s.placeholder}>
            <NoteIcon width={20} height={20} color={colors.subtle} />
          </View>
        )}
        <View style={s.middle}>
          <Text numberOfLines={1} style={track ? s.title : s.empty}>
            {track ? track.title : 'Pick a song to start listening'}
          </Text>
          {track ? (
            <Text numberOfLines={1} style={s.sub}>
              {buffering && playing ? 'Loading…' : `${track.artist} · ${FROM[track.from]}`}
            </Text>
          ) : null}
          <View style={s.timeRow}>
            <Text style={s.time}>{fmt(position)}</Text>
            <View style={s.track}>
              <View style={[s.fill, { width: `${pct * 100}%` }]} />
            </View>
            <Text style={s.time}>{fmt(duration)}</Text>
          </View>
        </View>
      </Pressable>
      <Pressable
        onPress={toggle}
        disabled={!track}
        hitSlop={6}
        accessibilityLabel={playing ? 'Pause' : 'Play'}
        style={s.play}
      >
        {playing ? (
          <PauseIcon width={24} height={24} color="#000" />
        ) : (
          <PlayIcon width={24} height={24} color="#000" />
        )}
      </Pressable>
      <Pressable
        onPress={next}
        disabled={!track}
        hitSlop={8}
        accessibilityLabel="Next"
        style={s.next}
      >
        <SkipForwardIcon width={22} height={22} color={track ? colors.fg : colors.subtle} />
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: space.md,
    marginBottom: space.sm,
    padding: space.sm,
    gap: space.sm,
    borderRadius: radius.xl,
  },
  inner: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    padding: space.sm,
    borderRadius: radius.lg,
    backgroundColor: 'rgba(255,255,255,0.06)',
  },
  placeholder: {
    width: 44,
    height: 44,
    borderRadius: radius.pill,
    backgroundColor: colors.surface2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  middle: { flex: 1, minWidth: 0 },
  title: { color: colors.fg, fontSize: 14, fontWeight: '600' },
  empty: { color: colors.muted, fontSize: 14, textAlign: 'center' },
  sub: { color: colors.muted, fontSize: 12, marginTop: 1 },
  timeRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 },
  time: { color: colors.muted, fontSize: 10, fontVariant: ['tabular-nums'] },
  track: {
    flex: 1,
    height: 3,
    borderRadius: 2,
    backgroundColor: colors.surface2,
    overflow: 'hidden',
  },
  fill: { height: 3, backgroundColor: colors.fg },
  play: {
    width: 46,
    height: 46,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(255,255,255,0.9)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  next: { paddingHorizontal: 4 },
});
