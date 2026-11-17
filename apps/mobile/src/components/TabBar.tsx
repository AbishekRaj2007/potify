import type { ComponentType } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { SvgProps } from 'react-native-svg';
import { colors, radius, space } from '../theme';
import { DownloadIcon, HomeIcon, SearchIcon, SlidersIcon } from './icons';

export type Tab = 'home' | 'search' | 'offline' | 'settings';

const TABS: Array<{ key: Tab; label: string; Icon: ComponentType<SvgProps> }> = [
  { key: 'home', label: 'Home', Icon: HomeIcon },
  { key: 'search', label: 'Search', Icon: SearchIcon },
  { key: 'offline', label: 'Offline', Icon: DownloadIcon },
  { key: 'settings', label: 'Settings', Icon: SlidersIcon },
];

/** The web's phone tab bar: one floating sheet of glass, red when active. */
export function TabBar({ tab, onChange }: { tab: Tab; onChange: (t: Tab) => void }) {
  return (
    <View style={s.bar} accessibilityRole="tablist">
      {TABS.map(({ key, label, Icon }) => {
        const on = key === tab;
        return (
          <Pressable
            key={key}
            onPress={() => onChange(key)}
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
    backgroundColor: colors.glassStrong,
    borderWidth: 1,
    borderColor: colors.glassBorder,
    boxShadow: '0 12px 44px rgba(0, 0, 0, 0.5)',
  },
  item: { alignItems: 'center', gap: 2, paddingHorizontal: space.sm, minWidth: 64 },
  label: { fontSize: 11, fontWeight: '500' },
});
