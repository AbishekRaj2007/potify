import { useEffect, useState } from 'react';
import { StatusBar, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { NowPlayingBar } from './src/components/NowPlayingBar';
import { TabBar, type Tab } from './src/components/TabBar';
import { ensurePlayer } from './src/player/player';
import { HomeScreen } from './src/screens/HomeScreen';
import { OfflineScreen } from './src/screens/OfflineScreen';
import { SearchScreen } from './src/screens/SearchScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';
import { useCatalog } from './src/state/catalog-store';
import { useOffline } from './src/state/offline-store';
import { useToast } from './src/state/toast-store';
import { colors, radius, space } from './src/theme';

const SCREENS: Record<Tab, () => React.JSX.Element> = {
  home: HomeScreen,
  search: SearchScreen,
  offline: OfflineScreen,
  settings: SettingsScreen,
};

function Toast() {
  const { message, kind } = useToast();
  if (!message) return null;
  return (
    <View style={s.toast} accessibilityLiveRegion="polite" accessibilityRole="alert">
      <Text style={[s.toastText, kind === 'error' && { color: colors.bad }]}>{message}</Text>
    </View>
  );
}

/**
 * The app shell (the web's AppShell at phone width): one screen at a time, the player and the floating tab bar
 * on top. Like the web's root layout, the player lives here so playback continues across tabs.
 */
export default function App() {
  const [tab, setTab] = useState<Tab>('home');
  const Screen = SCREENS[tab];

  useEffect(() => {
    void useOffline.getState().init();
    void useCatalog.getState().load();
    void ensurePlayer().catch(() => undefined); // retried on the first tap if it failed here
  }, []);

  return (
    <SafeAreaProvider>
      <StatusBar barStyle="light-content" />
      <SafeAreaView style={s.root} edges={['top', 'left', 'right']}>
        <View style={s.screen}>
          <Screen />
        </View>
      </SafeAreaView>
      <SafeAreaView style={s.dock} edges={['bottom']} pointerEvents="box-none">
        <Toast />
        <NowPlayingBar />
        <TabBar tab={tab} onChange={setTab} />
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  screen: { flex: 1 },
  dock: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingBottom: space.sm },
  toast: {
    marginHorizontal: space.lg,
    marginBottom: space.sm,
    padding: space.md,
    borderRadius: radius.md,
    backgroundColor: 'rgba(28, 28, 34, 0.96)',
    borderWidth: 1,
    borderColor: colors.glassBorder,
  },
  toastText: { color: colors.fg, fontSize: 14, lineHeight: 19 },
});
