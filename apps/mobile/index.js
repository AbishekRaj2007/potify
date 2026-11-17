/**
 * @format
 */

// First, before anything imports packages/core: Hermes has no crypto.subtle (see src/crypto/webcrypto-shim.ts).
import './src/crypto/install';
import { AppRegistry } from 'react-native';
import TrackPlayer from 'react-native-track-player';
import App from './App';
import { name as appName } from './app.json';
import { playbackService } from './src/player/service';

AppRegistry.registerComponent(appName, () => App);
// Lock screen, notification and headset controls keep working while the app is in the background.
TrackPlayer.registerPlaybackService(() => playbackService);
