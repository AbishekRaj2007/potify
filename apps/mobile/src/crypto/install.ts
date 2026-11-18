// Order matters: random numbers first (the OS generator, used by the shim's callers and by Nostr keys), then subtle.
import 'react-native-get-random-values';
import { installBrowserStubs } from './browser-stubs';
import { installWebCryptoShim } from './webcrypto-shim';

installWebCryptoShim();
installBrowserStubs();
