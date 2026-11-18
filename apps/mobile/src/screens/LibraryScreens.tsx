import { useMemo } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { ChevronRow } from '../components/ChevronRow';
import { DownloadIcon, HeartIcon, NoteIcon } from '../components/icons';
import { TrackList } from '../components/TrackList';
import { Card, PageHeader } from '../components/ui';
import { useAllTracks } from '../state/library';
import { useNav } from '../state/nav-store';
import { useOffline } from '../state/offline-store';
import { useTaste } from '../state/taste-store';
import { colors, radius, space, type } from '../theme';

export const fmtBytes = (b: number) =>
  b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)} GB` : `${Math.round(b / 1024 ** 2)} MB`;

/** My music: your songs on this phone (liked, saved offline). Adding files from the phone comes next. */
export function MyMusicScreen() {
  const likes = useTaste((s) => Object.keys(s.likes).length);
  const saved = useOffline((s) => Object.keys(s.pinned).length);
  const push = useNav((n) => n.push);
  return (
    <ScrollView contentContainerStyle={s.page}>
      <PageHeader
        label="Library"
        title="My music"
        description="Your songs on this phone. Nothing here is uploaded or shared unless you choose to."
        Icon={NoteIcon}
        tint={['#5a8dee', '#2a4fb5']}
      />
      <Card style={s.list}>
        <ChevronRow
          Icon={HeartIcon}
          tint={colors.accent}
          title="Liked songs"
          subtitle={`${likes} song${likes === 1 ? '' : 's'}`}
          onPress={() => push({ name: 'liked' })}
        />
        <View style={s.sep} />
        <ChevronRow
          Icon={DownloadIcon}
          tint="#7b61ff"
          title="Saved offline"
          subtitle={`${saved} song${saved === 1 ? '' : 's'}, play with no connection`}
          onPress={() => push({ name: 'offline' })}
        />
      </Card>
      <Text style={[type.small, s.note]}>
        Adding music files from this phone (and sharing them nearby) is coming in the next update.
      </Text>
    </ScrollView>
  );
}

export function LikedScreen() {
  const likes = useTaste((s) => s.likes);
  const tracks = useMemo(
    () =>
      Object.values(likes)
        .sort((a, b) => b.at - a.at)
        .map((l) => l.track),
    [likes],
  );
  return (
    <TrackList
      tracks={tracks}
      header={
        <PageHeader
          label="Playlist"
          title="Liked songs"
          description={`${tracks.length} song${tracks.length === 1 ? '' : 's'}, kept on this phone only.`}
          Icon={HeartIcon}
          tint={['#ff6a7a', '#b3122a']}
        />
      }
      empty="Tap the heart on any song to keep it here."
    />
  );
}

export function OfflineScreen() {
  const all = useAllTracks();
  const { pinned, usageBytes, capBytes } = useOffline();
  const mine = all.filter((t) => pinned[t.infohash]);
  const pct = capBytes > 0 ? Math.min(1, usageBytes / capBytes) : 0;
  return (
    <TrackList
      tracks={mine}
      header={
        <View>
          <PageHeader
            label="Library"
            title="Saved offline"
            description="Songs kept on this phone: they play with no connection and are never removed automatically."
            Icon={DownloadIcon}
            tint={['#7b61ff', '#3a1fd1']}
          />
          <Card style={s.storage}>
            <Text style={s.usage}>
              {fmtBytes(usageBytes)} of {fmtBytes(capBytes)} used
            </Text>
            <View style={s.meter}>
              <View style={[s.fill, { width: `${pct * 100}%` }]} />
            </View>
          </Card>
        </View>
      }
      empty="Long-press a song and choose Save offline."
    />
  );
}

const s = StyleSheet.create({
  page: { paddingHorizontal: space.lg, paddingBottom: 200 },
  list: { paddingVertical: space.sm, paddingHorizontal: space.md },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border, marginLeft: 56 },
  note: { marginTop: space.lg, textAlign: 'center' },
  storage: { gap: space.sm, marginBottom: space.lg },
  usage: { color: colors.fg, fontSize: 15, fontWeight: '600' },
  meter: {
    height: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.surface2,
    overflow: 'hidden',
  },
  fill: { height: 6, backgroundColor: colors.accent },
});
