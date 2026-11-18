import { Linking, StyleSheet, Text, View } from 'react-native';
import { DOWNLOAD_PAGE, useUpdate } from '../state/update-store';
import { colors, space } from '../theme';
import { Button, Card } from './ui';

/** Shown on Home and Settings when the site lists a newer version than this one. */
export function UpdateBanner() {
  const available = useUpdate((s) => s.available);
  if (!available) return null;
  return (
    <Card strong style={s.card}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={s.title}>Update available: {available.versionName}</Text>
        <Text style={s.sub}>Download it from the Swarmplay site and install it over this one.</Text>
      </View>
      <Button primary small label="Get it" onPress={() => void Linking.openURL(DOWNLOAD_PAGE)} />
    </Card>
  );
}

const s = StyleSheet.create({
  card: { flexDirection: 'row', alignItems: 'center', gap: space.md, marginBottom: space.lg },
  title: { color: colors.fg, fontSize: 15, fontWeight: '700' },
  sub: { color: colors.muted, fontSize: 13 },
});
