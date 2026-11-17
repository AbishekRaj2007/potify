import { StyleSheet, Text, View } from 'react-native';
import { TrackList } from '../components/TrackList';
import { useCatalog } from '../state/catalog-store';
import { useOffline } from '../state/offline-store';
import { colors, glass, radius, space, type } from '../theme';

export const fmtBytes = (b: number) =>
  b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)} GB` : `${Math.round(b / 1024 ** 2)} MB`;

/** Songs saved on this phone (the web's Offline page): playable with no connection, never auto-removed. */
export function OfflineScreen() {
  const tracks = useCatalog((s) => s.tracks);
  const { saved, usageBytes, capBytes } = useOffline();
  const mine = tracks.filter((t) => saved[t.infohash]);
  const pct = capBytes > 0 ? Math.min(1, usageBytes / capBytes) : 0;

  const header = (
    <View style={s.header}>
      <Text style={type.title}>Offline</Text>
      <View style={[glass, s.card]}>
        <Text style={s.usage}>
          {fmtBytes(usageBytes)} of {fmtBytes(capBytes)} used
        </Text>
        <View style={s.meter}>
          <View style={[s.fill, { width: `${pct * 100}%` }]} />
        </View>
        <Text style={type.small}>Long-press any song to save it on this phone or remove it.</Text>
      </View>
    </View>
  );

  return <TrackList tracks={mine} header={header} empty="No songs saved yet." />;
}

const s = StyleSheet.create({
  header: { paddingTop: space.lg, paddingBottom: space.md, gap: space.md },
  card: { padding: space.lg, gap: space.sm },
  usage: { color: colors.fg, fontSize: 15, fontWeight: '600' },
  meter: {
    height: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.surface2,
    overflow: 'hidden',
  },
  fill: { height: 6, backgroundColor: colors.accent },
});
