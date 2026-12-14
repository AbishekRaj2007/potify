import { Alert, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { SlidersIcon } from '../components/icons';
import { UpdateBanner } from '../components/UpdateBanner';
import { Button, PageHeader, Section } from '../components/ui';
import { BUILTIN_CHANNEL, SITE_URL } from '../config';
import { useCatalog } from '../state/catalog-store';
import { CAP_CHOICES, useOffline } from '../state/offline-store';
import { useSound } from '../state/sound-store';
import { useTaste } from '../state/taste-store';
import { useToast } from '../state/toast-store';
import { APP_VERSION } from '../state/update-store';
import { colors, radius, space, type } from '../theme';
import { fmtBytes } from './LibraryScreens';

/** Settings: storage limit, suggestions, the channel, and what this app does and does not do (kept honest). */
export function SettingsScreen() {
  const { capBytes, usageBytes, setCap } = useOffline();
  const { channelName, from, tracks } = useCatalog();
  const plays = useTaste((t) => t.plays.length);
  const toast = useToast((st) => st.show);
  const { evenVolume, setEvenVolume } = useSound();

  return (
    <ScrollView contentContainerStyle={s.content}>
      <PageHeader
        label="Preferences"
        title="Settings"
        description="Everything here stays on this phone."
        Icon={SlidersIcon}
        tint={['#6e6e78', '#36363c']}
      />
      <UpdateBanner />

      <Section title="Storage limit">
        <Text style={type.small}>
          Saved songs never go above this. {fmtBytes(usageBytes)} used now.
        </Text>
        <View style={s.choices}>
          {CAP_CHOICES.map((b) => {
            const on = b === capBytes;
            return (
              <Pressable
                key={b}
                onPress={() =>
                  void setCap(b).then((r) => !r.ok && r.message && toast(r.message, 'error'))
                }
                accessibilityRole="radio"
                accessibilityState={{ checked: on }}
                style={[s.chip, on && s.chipOn]}
              >
                <Text style={[s.chipText, on && s.chipTextOn]}>{fmtBytes(b)}</Text>
              </Pressable>
            );
          })}
        </View>
      </Section>

      <Section title="Sound">
        <View style={s.row}>
          <Text style={[type.body, s.rowLabel]}>Even out volume</Text>
          <Switch
            value={evenVolume}
            onValueChange={(on) => void setEvenVolume(on)}
            trackColor={{ true: colors.accent, false: colors.surface3 }}
            accessibilityLabel="Even out volume"
          />
        </View>
        <Text style={type.small}>
          Turns loud songs down to the level of the others, using the loudness the publisher
          measured. Quiet songs are never boosted. Applies from the next song you start.
        </Text>
      </Section>

      <Section title="Recommendations">
        <Text style={type.small}>
          Home suggests songs from what you play, like and skip, computed on this phone. {plays}{' '}
          counted play{plays === 1 ? '' : 's'} so far.
        </Text>
        <Button
          small
          label="Reset what Home learned"
          onPress={() =>
            Alert.alert(
              'Reset what Home learned?',
              'Plays and skips are forgotten. Your liked songs stay.',
              [
                { text: 'Cancel', style: 'cancel' },
                {
                  text: 'Reset',
                  style: 'destructive',
                  onPress: () => {
                    useTaste.getState().resetHistory();
                    toast('Home starts fresh.');
                  },
                },
              ],
            )
          }
        />
      </Section>

      <Section title="Channel">
        <Text style={type.body}>{channelName}</Text>
        <Text style={type.small}>
          {tracks.length} songs · {from === 'saved' ? 'showing the saved copy' : 'up to date'}
        </Text>
        <Text style={s.mono}>Key {BUILTIN_CHANNEL.publicKey.slice(0, 12)}…</Text>
        <Text style={type.small}>
          Every catalog is checked against this key before it is shown, and every saved song against
          its fingerprint (SHA-256).
        </Text>
      </Section>

      <Section title="About this app">
        <Text style={s.para}>
          No account and no server database: the catalog and your saved songs live on this phone.
        </Text>
        <Text style={s.para}>
          Songs come from the channel&apos;s hosted copy ({SITE_URL}), from your saved copies, or
          straight from devices on your wifi through Nearby. Sharing happens only while the app is
          open.
        </Text>
        <Text style={s.para}>
          Privacy: in Nearby, devices in the same room can see your connection&apos;s IP address, as
          with any peer-to-peer connection, and public Nostr relays introduce the devices to each
          other. Nothing else leaves this phone: no account, no tracking, no server database.
        </Text>
        <Text style={s.mono}>
          Version {APP_VERSION.versionName} ({APP_VERSION.versionCode})
        </Text>
      </Section>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  content: { paddingHorizontal: space.lg, paddingBottom: 200, gap: space.lg },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.xs },
  chip: {
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  chipOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  chipText: { color: colors.fg, fontSize: 14, fontWeight: '500' },
  chipTextOn: { color: '#fff' },
  mono: { color: colors.muted, fontSize: 12, fontFamily: 'monospace' },
  para: { color: colors.muted, fontSize: 14, lineHeight: 20 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  rowLabel: { flex: 1 },
});
