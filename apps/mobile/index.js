/**
 * @format
 */

// First, before anything imports packages/core: Hermes has no crypto.subtle (see src/crypto/webcrypto-shim.ts).
import './src/crypto/install';
import { AppRegistry } from 'react-native';
import App from './App';
import { name as appName } from './app.json';

AppRegistry.registerComponent(appName, () => App);
