import { useEffect } from 'react';
import { BackHandler, StatusBar, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { ColorField } from './src/components/ColorField';
import { NowPlayingBar } from './src/components/NowPlayingBar';
import { TabBar } from './src/components/TabBar';
import { TopBar } from './src/components/TopBar';
import { autoStartLobby } from './src/nearby/lobby';
import { AudioEngine } from './src/player/AudioEngine';
import { loadSourceHealth } from './src/player/source-health';
import { HomeScreen } from './src/screens/HomeScreen';
import { LikedScreen, MyMusicScreen, OfflineScreen } from './src/screens/LibraryScreens';
import { NearbyScreen } from './src/screens/NearbyScreen';
import { SearchScreen } from './src/screens/SearchScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';
import { TrackScreen } from './src/screens/TrackScreen';
import { useCatalog } from './src/state/catalog-store';
import { useNav, type Route, type Tab } from './src/state/nav-store';
import { useOffline } from './src/state/offline-store';
import { useSound } from './src/state/sound-store';
import { useTaste } from './src/state/taste-store';
import { useToast } from './src/state/toast-store';
import { useUpdate } from './src/state/update-store';
import { kv } from './src/storage/kv';
import { colors, glassStrong, radius, space } from './src/theme';

const TABS: Record<Tab, () => React.JSX.Element> = {
  home: HomeScreen,
  search: SearchScreen,
  music: MyMusicScreen,
  nearby: NearbyScreen,
  settings: SettingsScreen,
};

function Page({ route }: { route: Route }) {
  switch (route.name) {
    case 'liked':
      return <LikedScreen />;
    case 'offline':
      return <OfflineScreen />;
    case 'track':
      return <TrackScreen id={route.id} />;
  }
}

function Toast() {
  const { message, kind } = useToast();
  if (!message) return null;
  return (
    <View style={[glassStrong, s.toast]} accessibilityLiveRegion="polite" accessibilityRole="alert">
      <Text
        style={[
          s.toastText,
          kind === 'error' && { color: colors.bad },
          kind === 'success' && { color: colors.good },
        ]}
      >
        {message}
      </Text>
    </View>
  );
}

/**
 * The app shell (the web's AppShell at phone width): the colour field behind everything, the top bar, one screen,
 * and the player and tab bar floating on top. Like the web's root layout, the audio lives here so playback
 * continues across tabs.
 */
export default function App() {
  const { tab, stack } = useNav();
  const Screen = TABS[tab];
  const page = stack[stack.length - 1];

  useEffect(() => {
    void useOffline.getState().init();
    void useTaste.getState().load();
    void useSound.getState().load();
    void useCatalog.getState().load();
    void loadSourceHealth(kv); // which hosts answered fast or failed before, so plays start on the best one
    void autoStartLobby();
    void useUpdate.getState().check();
    const sub = BackHandler.addEventListener('hardwareBackPress', () => useNav.getState().back());
    return () => sub.remove();
  }, []);

  return (
    <SafeAreaProvider>
      <StatusBar barStyle="light-content" />
      <AudioEngine />
      <ColorField />
      <SafeAreaView style={s.root} edges={['top', 'left', 'right']}>
        <TopBar />
        <View style={s.screen}>{page ? <Page route={page} /> : <Screen />}</View>
      </SafeAreaView>
      <SafeAreaView style={s.dock} edges={['bottom']} pointerEvents="box-none">
        <Toast />
        <NowPlayingBar />
        <TabBar />
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const s = StyleSheet.create({
  root: { flex: 1 },
  screen: { flex: 1 },
  dock: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingBottom: space.sm },
  toast: {
    marginHorizontal: space.lg,
    marginBottom: space.sm,
    padding: space.md,
    borderRadius: radius.md,
  },
  toastText: { color: colors.fg, fontSize: 14, lineHeight: 19 },
});
