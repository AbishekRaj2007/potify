import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useNav } from '../state/nav-store';
import { colors, glassThin, radius, space } from '../theme';
import { ArrowLeftIcon } from './icons';

/** The web's top bar: a round glass back button (when there is somewhere to go back to) and the profile button. */
export function TopBar() {
  const { stack, back, go } = useNav();
  return (
    <View style={s.bar}>
      {stack.length > 0 ? (
        <Pressable
          onPress={back}
          accessibilityLabel="Go back"
          style={[glassThin, s.round]}
          hitSlop={6}
        >
          <ArrowLeftIcon width={18} height={18} color={colors.fg} />
        </Pressable>
      ) : (
        <View style={s.round} />
      )}
      <Pressable
        onPress={() => go('settings')}
        accessibilityLabel="Profile and settings"
        style={s.avatar}
        hitSlop={6}
      >
        <Text style={s.avatarText}>S</Text>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  bar: {
    height: 60,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.lg,
  },
  round: {
    width: 38,
    height: 38,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatar: {
    width: 38,
    height: 38,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundImage: 'linear-gradient(135deg, #ff6a7a, #fa243c)',
    boxShadow: '0 6px 16px rgba(250,36,60,0.35)',
  },
  avatarText: { color: '#fff', fontSize: 13, fontWeight: '700' },
});
