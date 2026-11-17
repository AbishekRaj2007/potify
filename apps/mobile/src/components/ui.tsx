import type { ComponentType, ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import type { SvgProps } from 'react-native-svg';
import { colors, glass, glassStrong, radius, space, type } from '../theme';

/** The web's .btn / .btn-primary: a red pill with a soft glow, or a glass pill. */
export function Button({
  label,
  onPress,
  primary,
  disabled,
  small,
  center,
}: {
  label: string;
  onPress: () => void;
  primary?: boolean;
  disabled?: boolean;
  small?: boolean;
  /** Centre the button in a centred card. */
  center?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled: Boolean(disabled) }}
      style={({ pressed }) => [
        s.btn,
        small && s.btnSmall,
        center && { alignSelf: 'center' },
        primary ? s.primary : s.secondary,
        pressed && { transform: [{ scale: 0.97 }] },
        disabled && { opacity: 0.5 },
      ]}
    >
      <Text style={[s.btnText, small && { fontSize: 14 }]}>{label}</Text>
    </Pressable>
  );
}

/** A glass panel (the web's .glass / .glass-strong cards). */
export function Card({
  children,
  strong,
  style,
}: {
  children: ReactNode;
  strong?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  return <View style={[strong ? glassStrong : glass, s.card, style]}>{children}</View>;
}

/** A card with a title, as the web's settings and nearby sections. */
export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card style={{ gap: space.sm }}>
      <Text style={type.heading}>{title}</Text>
      {children}
    </Card>
  );
}

/**
 * The web's PageShell header: a big tinted tile with the page's icon, a small red label, a huge title and one line
 * saying what the page is for.
 */
export function PageHeader({
  label,
  title,
  description,
  Icon,
  tint,
}: {
  label: string;
  title: string;
  description?: string;
  Icon: ComponentType<SvgProps>;
  tint: [string, string];
}) {
  return (
    <View style={s.header}>
      <View
        style={[s.tile, { backgroundImage: `linear-gradient(135deg, ${tint[0]}, ${tint[1]})` }]}
      >
        <Icon width={64} height={64} color="#fff" />
      </View>
      <Text style={s.eyebrow}>{label}</Text>
      <Text style={type.hero}>{title}</Text>
      {description ? <Text style={s.description}>{description}</Text> : null}
    </View>
  );
}

const s = StyleSheet.create({
  btn: {
    alignSelf: 'flex-start',
    paddingHorizontal: 22,
    paddingVertical: 12,
    borderRadius: radius.pill,
    borderWidth: 1,
  },
  btnSmall: { paddingHorizontal: 16, paddingVertical: 8 },
  primary: {
    backgroundColor: colors.accent,
    borderColor: 'rgba(255,255,255,0.25)',
    backgroundImage: 'linear-gradient(180deg, #ff4d63, #e81c33)',
    boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.35), 0 8px 24px rgba(250,36,60,0.35)',
  },
  secondary: {
    backgroundColor: 'rgba(255,255,255,0.12)',
    borderColor: colors.glassBorder,
    boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.25)',
  },
  btnText: { color: '#fff', fontSize: 15, fontWeight: '600' },
  card: { padding: space.xl - 4, borderRadius: radius.xxl },
  header: { paddingTop: space.sm, paddingBottom: space.lg, gap: space.sm },
  tile: {
    width: 148,
    height: 148,
    borderRadius: radius.xxl,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: space.lg,
    boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.35), 0 16px 40px rgba(0,0,0,0.45)',
  },
  eyebrow: { color: colors.accent, fontSize: 14, fontWeight: '600' },
  description: { color: colors.muted, fontSize: 15, lineHeight: 21 },
});
