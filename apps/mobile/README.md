# Swarmplay for Android (React Native)

The phone version of Swarmplay, built with the React Native CLI. Same channel, same rules, same look as the web app.
There is still no account and no server database: the phone fetches the signed catalog, checks it against the
channel key built into the app, and keeps the verified copy for offline use.

## What it does (v1)

- **The web app's look:** colour field, liquid glass, top bar, and the five tabs (Home, Search, My music, Nearby,
  Settings). Home has the greeting, Liked / Recently played shelves and core's on-device suggestions.
- **Nearby:** joins the same lobby as browsers on your wifi (trystero over react-native-webrtc, Nostr relays),
  plays what they share straight from their devices (verified by SHA-256), and shares back the songs it holds.
- **Plays songs** from the channel's hosted copy (the web seed, https only) or a saved file, in the background,
  with notification controls (react-native-video / Android Media3). The queue lives in a small JS store.
- **Saves songs offline** (long-press a song). Space is reserved through core's `CacheManager` first, the file
  goes straight to disk, and it is deleted unless its SHA-256 and size match the catalog.
- **Shares logic with the web app** through `packages/core`: catalog verification, CacheManager, search.

Not yet: adding your own files from the phone, the public swarm, WebTorrent, publishing, embedded cover pictures.

## Run it

Needs Java 17 and the Android SDK (`ANDROID_HOME`), plus an emulator or a phone with USB debugging.

```bash
pnpm --filter @swarmplay/mobile start      # Metro (JS dev server)
pnpm --filter @swarmplay/mobile android    # build and install the debug app
pnpm --filter @swarmplay/mobile test       # Jest unit tests
```

Release APK (bundles the JS, no Metro needed; signed with the debug key, so for testing only):

```bash
cd apps/mobile/android && ./gradlew assembleRelease
# -> app/build/outputs/apk/release/app-release.apk
```

## How it fits the monorepo

- **pnpm workspace:** `metro.config.js` watches `packages/core` and the root pnpm store; `jest.config.js`
  transforms pnpm's `.pnpm` paths; `@react-native/gradle-plugin`, `@react-native/codegen` and `hermes-compiler` are listed
  as dev dependencies so Gradle finds them inside this app (pnpm only links direct dependencies).
- **Web Crypto:** Hermes has no `crypto.subtle`, so `src/crypto/webcrypto-shim.ts` provides SHA-256 and Ed25519
  verify (via @noble) before core loads. It cannot sign: the phone never holds a private key.
- **The channel key** is pinned in `src/config.ts`. Changing the channel key needs an app update.
