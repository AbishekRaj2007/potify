import { StyleSheet, Text, View } from 'react-native';
import { LogoMark } from '../components/icons';
import { TrackList } from '../components/TrackList';
import { isPlayable, useCatalog } from '../state/catalog-store';
import { colors, glass, space, type } from '../theme';

/** Home: the channel's songs. (The web's shelves and suggestions come later; the catalog is the same.) */
export function HomeScreen() {
  const { tracks, status, notice, channelName, load } = useCatalog();
  const hosted = tracks.filter(isPlayable).length;

  const header = (
    <View style={s.header}>
      <View style={s.brand}>
        <LogoMark width={32} height={32} />
        <Text style={type.title}>Swarmplay</Text>
      </View>
      <Text style={s.channel}>
        {channelName} · {tracks.length} song{tracks.length === 1 ? '' : 's'}
        {tracks.length > hosted ? ` · ${hosted} playable on this phone` : ''}
      </Text>
      {notice ? (
        <View style={[glass, s.notice]} accessibilityRole="alert">
          <Text style={s.noticeText}>{notice}</Text>
        </View>
      ) : null}
    </View>
  );

  return (
    <TrackList
      tracks={tracks}
      header={header}
      refreshing={status === 'loading'}
      onRefresh={() => void load()}
      empty={
        status === 'loading'
          ? 'Loading the catalog…'
          : status === 'error'
            ? 'Pull down to try again.'
            : 'This channel has no songs yet. Songs shared peer-to-peer (Nearby, the public swarm) are only on the web app for now.'
      }
    />
  );
}

const s = StyleSheet.create({
  header: { paddingTop: space.lg, paddingBottom: space.md, gap: space.sm },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  channel: { color: colors.muted, fontSize: 13 },
  notice: { padding: space.md, borderRadius: 14 },
  noticeText: { color: colors.warn, fontSize: 13, lineHeight: 18 },
});
