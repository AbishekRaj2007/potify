import { Linking, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Cover } from '../components/Cover';
import { HeartButton } from '../components/HeartButton';
import { fmtTime } from '../components/TrackRow';
import { Button, Card } from '../components/ui';
import { playSong } from '../player/play-song';
import { currentTrack, usePlayer } from '../player/player-store';
import { httpsSources } from '../player/source';
import { useAllTracks, useFindTrack, usePlayable } from '../state/library';
import { useNearby } from '../state/nearby-store';
import { useOffline } from '../state/offline-store';
import { useTaste } from '../state/taste-store';
import { useToast } from '../state/toast-store';
import { colors, space, type } from '../theme';
import { fmtBytes } from './LibraryScreens';

/** One song (the web's /track page): big cover, play, heart, save offline, and where it came from. */
export function TrackScreen({ id }: { id: string }) {
  const t = useFindTrack(id);
  const all = useAllTracks();
  const playable = usePlayable();
  const active = usePlayer(currentTrack);
  const paused = usePlayer((s) => s.paused);
  const saved = useOffline((s) => Boolean(s.saved[id]));
  const pinned = useOffline((s) => Boolean(s.pinned[id]));
  const busy = useOffline((s) => Boolean(s.busy[id]));
  const fromNearby = useNearby((s) => Boolean(s.ids[id]));
  const toast = useToast((s) => s.show);

  if (!t)
    return (
      <View style={s.page}>
        <Text style={type.small}>This song is no longer in any catalog on this phone.</Text>
      </View>
    );

  const isCurrent = active?.id === t.infohash;
  const can = playable(t);
  const open = (url?: string | null) =>
    url?.startsWith('https://') || url?.startsWith('http://')
      ? void Linking.openURL(url)
      : undefined;

  const save = async () => {
    const r = await useOffline.getState().save(t);
    if (r.ok) toast(`"${t.title}" is saved for offline listening.`, 'success');
    else if (r.message) toast(r.message, 'error');
  };

  return (
    <ScrollView contentContainerStyle={s.page}>
      <View style={s.coverWrap}>
        <Cover seed={t.sha256} size={260} />
      </View>
      <Text style={type.title}>{t.title}</Text>
      <Text style={s.artist}>
        {t.artist}
        {t.album ? ` · ${t.album}` : ''}
      </Text>
      <View style={s.actions}>
        <Button
          primary
          disabled={!can}
          label={isCurrent && !paused ? 'Pause' : 'Play'}
          onPress={() => (isCurrent ? usePlayer.getState().toggle() : void playSong(all, t))}
        />
        {pinned ? (
          <Button label="Remove from phone" onPress={() => void useOffline.getState().remove(id)} />
        ) : (
          <Button
            label={busy ? 'Saving…' : 'Save offline'}
            disabled={busy || (httpsSources(t).length === 0 && !saved)}
            onPress={() => void save()}
          />
        )}
        <View style={s.heart}>
          <HeartButton track={t} size={26} />
        </View>
      </View>
      {!can ? (
        <Text style={s.warn}>
          {fromNearby
            ? 'Join the Nearby lobby to get this song from the person sharing it.'
            : 'Not available right now: it has no hosted copy and nobody nearby is sharing it.'}
        </Text>
      ) : null}

      <Card style={s.details}>
        <Row k="License" v={t.license} onPress={() => open(t.licenseUrl)} />
        <Row
          k="Source"
          v={t.sourceUrl ? 'Open the original page' : 'Not given'}
          onPress={() => open(t.sourceUrl)}
        />
        <Row k="Length" v={fmtTime(t.durationS)} />
        <Row
          k="File"
          v={`${t.format.toUpperCase()} · ${fmtBytes(t.sizeBytes)} · ${t.bitrateKbps} kbps`}
        />
        <Row k="From" v={fromNearby ? 'Shared nearby (unverified publisher)' : 'Your channel'} />
        <Row k="Fingerprint" v={`${t.sha256.slice(0, 16)}…`} mono />
      </Card>
      <Button
        small
        label="Not interested"
        onPress={() => {
          useTaste.getState().logFeedback(t, 'hide');
          toast('Home will not suggest this song again.');
        }}
      />
    </ScrollView>
  );
}

function Row({
  k,
  v,
  onPress,
  mono,
}: {
  k: string;
  v: string;
  onPress?: () => void;
  mono?: boolean;
}) {
  return (
    <View style={s.row}>
      <Text style={s.k}>{k}</Text>
      <Text
        style={[s.v, onPress && s.link, mono && { fontFamily: 'monospace', fontSize: 12 }]}
        onPress={onPress}
        numberOfLines={2}
      >
        {v}
      </Text>
    </View>
  );
}

const s = StyleSheet.create({
  page: { paddingHorizontal: space.lg, paddingBottom: 200, gap: space.md },
  coverWrap: { alignItems: 'center', marginVertical: space.md },
  artist: { color: colors.muted, fontSize: 16, marginTop: -space.sm },
  actions: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: space.md },
  heart: { padding: space.sm },
  warn: { color: colors.warn, fontSize: 13, lineHeight: 18 },
  details: { gap: space.sm },
  row: { flexDirection: 'row', gap: space.md },
  k: { color: colors.muted, fontSize: 14, width: 92 },
  v: { color: colors.fg, fontSize: 14, flex: 1 },
  link: { color: colors.accent },
});
