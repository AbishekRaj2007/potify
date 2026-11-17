import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { BUILTIN_CHANNEL, SITE_URL } from '../config';
import { useCatalog } from '../state/catalog-store';
import { CAP_CHOICES, useOffline } from '../state/offline-store';
import { useToast } from '../state/toast-store';
import { colors, glass, radius, space, type } from '../theme';
import { fmtBytes } from './OfflineScreen';

const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <View style={[glass, s.section]}>
    <Text style={type.heading}>{title}</Text>
    {children}
  </View>
);

/** Settings: storage limit, the channel, and what this app does and does not do (kept honest, as on the web). */
export function SettingsScreen() {
  const { capBytes, usageBytes, setCap } = useOffline();
  const { channelName, from, tracks } = useCatalog();
  const toast = useToast((st) => st.show);

  return (
    <ScrollView contentContainerStyle={s.content}>
      <Text style={type.title}>Settings</Text>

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
          This first phone version streams songs from the channel&apos;s hosted copy ({SITE_URL})
          and plays saved songs offline. It does not yet share songs device to device; Nearby and
          the public swarm are on the web app for now.
        </Text>
      </Section>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  content: { padding: space.lg, paddingBottom: 190, gap: space.lg },
  section: { padding: space.lg, gap: space.sm },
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
});
