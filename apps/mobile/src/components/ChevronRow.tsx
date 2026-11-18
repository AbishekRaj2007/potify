import type { ComponentType } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { SvgProps } from 'react-native-svg';
import { colors, radius, space } from '../theme';
import { ArrowRightIcon } from './icons';

/** A list row that opens a page: coloured icon, title, subtitle, chevron (the web sidebar's library rows). */
export function ChevronRow({
  Icon,
  tint,
  title,
  subtitle,
  onPress,
}: {
  Icon: ComponentType<SvgProps>;
  tint: string;
  title: string;
  subtitle?: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => [s.row, pressed && { backgroundColor: colors.surface }]}
    >
      <View style={[s.icon, { backgroundColor: tint }]}>
        <Icon width={20} height={20} color="#fff" />
      </View>
      <View style={s.text}>
        <Text style={s.title}>{title}</Text>
        {subtitle ? <Text style={s.sub}>{subtitle}</Text> : null}
      </View>
      <ArrowRightIcon width={16} height={16} color={colors.subtle} />
    </Pressable>
  );
}

const s = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingVertical: space.md,
    paddingHorizontal: space.sm,
    borderRadius: radius.md,
  },
  icon: { width: 40, height: 40, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1 },
  title: { color: colors.fg, fontSize: 16, fontWeight: '600' },
  sub: { color: colors.muted, fontSize: 13, marginTop: 2 },
});
