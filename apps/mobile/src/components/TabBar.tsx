import type { ComponentType } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { SvgProps } from 'react-native-svg';
import { useNav, type Tab } from '../state/nav-store';
import { colors, glassStrong, radius, space } from '../theme';
import { HomeIcon, NoteIcon, SearchIcon, SlidersIcon, WifiIcon } from './icons';

/** The web's phone tabs (AppShell MOBILE_TABS): Home, Search, My music, Nearby, Settings. */
const TABS: Array<{ key: Tab; label: string; Icon: ComponentType<SvgProps> }> = [
  { key: 'home', label: 'Home', Icon: HomeIcon },
  { key: 'search', label: 'Search', Icon: SearchIcon },
  { key: 'music', label: 'My music', Icon: NoteIcon },
  { key: 'nearby', label: 'Nearby', Icon: WifiIcon },
  { key: 'settings', label: 'Settings', Icon: SlidersIcon },
];

/** One floating sheet of glass, the active tab in red. */
export function TabBar() {
  const { tab, go } = useNav();
  return (
    <View style={[glassStrong, s.bar]} accessibilityRole="tablist">
      {TABS.map(({ key, label, Icon }) => {
        const on = key === tab;
        return (
          <Pressable
            key={key}
            onPress={() => go(key)}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            accessibilityLabel={label}
            style={s.item}
          >
            <Icon width={24} height={24} color={on ? colors.accent : colors.muted} />
            <Text style={[s.label, { color: on ? colors.accent : colors.muted }]}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const s = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    marginHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.xl,
  },
  item: { alignItems: 'center', gap: 2, flex: 1 },
  label: { fontSize: 11, fontWeight: '500' },
});
