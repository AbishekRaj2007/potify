import { StyleSheet, Text, View } from 'react-native';
import { WifiIcon } from '../components/icons';
import { TrackList } from '../components/TrackList';
import { Button, PageHeader, Section } from '../components/ui';
import { forgetPublisher, startLobby, stopLobby } from '../nearby/lobby';
import { useNearby } from '../state/nearby-store';
import { colors, space, type } from '../theme';

/**
 * Nearby, as on the web: everyone on the same wifi lands in the same room and plays what the others share, device to
 * device. The phone meets browsers through Nostr relays + WebRTC (the web's torrent-free path).
 */
export function NearbyScreen() {
  const { status, error, room, peers, tracks, publishers } = useNearby();
  const joined = status === 'on';
  const busy = status === 'finding' || status === 'joining';

  const header = (
    <View style={{ gap: space.lg }}>
      <PageHeader
        label="Lobby"
        title="Nearby"
        description="Share songs with everyone on the same wifi, and play what they share. No account, no upload, no hosting."
        Icon={WifiIcon}
        tint={['#3f8f94', '#7cb9bb']}
      />
      <Section title="This network's lobby">
        <Text style={type.small}>
          Everyone who joins from the same wifi lands in the same room. You then see what they share
          and they see what you share. Songs go straight from device to device.
        </Text>
        <View style={s.joinRow}>
          {joined ? (
            <Button label="Leave the lobby" onPress={() => void stopLobby()} />
          ) : (
            <Button
              primary
              disabled={busy}
              label={
                status === 'finding'
                  ? 'Finding your network…'
                  : status === 'joining'
                    ? 'Joining…'
                    : 'Join the lobby'
              }
              onPress={() => void startLobby()}
            />
          )}
          <Text style={[s.status, joined && { color: colors.good }]} testID="lobby-status">
            {joined
              ? `Joined room ${room} · ${peers} other device${peers === 1 ? '' : 's'} connected`
              : 'Not joined'}
          </Text>
        </View>
        {error ? <Text style={s.error}>{error}</Text> : null}
        <Text style={[type.tiny, { lineHeight: 16 }]}>
          How it works and what it reveals: the app asks a public STUN server for your
          network&apos;s public address (or, if that is blocked, a public HTTPS service) and uses a
          hash of it as the room name; Nostr relays introduce devices that arrive at the same room.
          Devices on the same network can then connect, see which songs you share and see your
          connection&apos;s address, as with any peer-to-peer connection. Sharing works while the
          app is open.
        </Text>
      </Section>
      <Text style={[type.heading, { marginTop: space.sm }]}>
        Shared by others on this network ({tracks.length})
      </Text>
      <Text style={type.small}>
        These come from people you haven&apos;t chosen to trust. Each lists its license and source,
        but nobody has checked them. A song can only be fetched while someone who has it keeps the
        app open.
      </Text>
    </View>
  );

  const footer = publishers.length > 0 && (
    <Section title="People sharing">
      {publishers.map((p) => (
        <View key={p.publicKey} style={s.person}>
          <Text style={s.personName} numberOfLines={1}>
            {p.name} <Text style={s.mono}>{p.publicKey.slice(0, 8)}</Text>
          </Text>
          <Text style={s.link} onPress={() => void forgetPublisher(p.publicKey, false)}>
            Forget
          </Text>
          <Text
            style={[s.link, { color: colors.bad }]}
            onPress={() => void forgetPublisher(p.publicKey, true)}
          >
            Block
          </Text>
        </View>
      ))}
    </Section>
  );

  return (
    <TrackList
      tracks={tracks}
      header={
        <View>
          {header}
          {footer ? <View style={{ marginTop: space.lg }}>{footer}</View> : null}
        </View>
      }
      empty={
        joined
          ? 'Nothing shared yet. Songs appear here as soon as someone nearby shares one.'
          : 'Join the lobby to see what people on this network share.'
      }
    />
  );
}

const s = StyleSheet.create({
  joinRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: space.md,
    marginVertical: space.xs,
  },
  status: { color: colors.muted, fontSize: 14, flexShrink: 1 },
  error: { color: colors.bad, fontSize: 14, lineHeight: 19 },
  person: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.xs },
  personName: { color: colors.fg, fontSize: 14, flex: 1 },
  mono: { color: colors.muted, fontSize: 12, fontFamily: 'monospace' },
  link: { color: colors.muted, fontSize: 13, textDecorationLine: 'underline' },
});
