# Releasing the Android app (direct download)

The app is installed straight from a download, not from the Play Store. These are the steps, in order. Nothing in this
file is secret; the signing key and its passwords never go in the repo.

## 1. Create the release signing key (once, ever)

Android only installs an update that is signed with the same key as the installed app. Lose the key and nobody can
update; leak it and someone else can publish "updates". So: create it once, keep it out of the repo, back it up.

```bash
mkdir -p ~/.swarmplay && keytool -genkeypair -keystore ~/.swarmplay/release.keystore -alias swarmplay -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=Swarmplay"
```

`keytool` asks for a password. Use a long one and store it in a password manager. Then back up
`~/.swarmplay/release.keystore` somewhere safe and offline (an encrypted USB stick, a password manager attachment).
The certificate name is just "Swarmplay": no personal name is needed anywhere.

## 2. Tell Gradle where the key is (on the release machine only)

Add to `~/.gradle/gradle.properties` (your home folder, not the repo):

```properties
SWARMPLAY_UPLOAD_STORE_FILE=/Users/YOU/.swarmplay/release.keystore
SWARMPLAY_UPLOAD_STORE_PASSWORD=the-password
SWARMPLAY_UPLOAD_KEY_ALIAS=swarmplay
SWARMPLAY_UPLOAD_KEY_PASSWORD=the-password
```

Without these, a release build stops with an error instead of signing with the public debug key. (CI can pass the
same values as `ORG_GRADLE_PROJECT_SWARMPLAY_UPLOAD_*` environment variables.)

## 3. Before each release

- Bump `apps/mobile/version.json`: `versionCode` +1 (Android refuses an update with the same or a lower number) and
  `versionName` (`1.0.0` → `1.0.1`, or `1.1.0` for new features).
- `pnpm lint && pnpm typecheck && pnpm test`.
- Try it on at least one real phone: open the app, play a hosted song, save one offline, join Nearby with another
  device on the same wifi and play a song from it.
- The channel should have some hosted songs, or new users see an empty Home unless someone nearby is sharing.

## 4. Build

```bash
pnpm mobile:release -- --base-url https://YOUR-HOST/downloads
```

`--base-url` is the https folder you will upload the files to. The command builds the release, then writes to
`apps/mobile/release/` (git-ignored):

- `swarmplay-<version>-arm64.apk`: almost every phone from the last several years (~30-40 MB);
- `swarmplay-<version>-arm32.apk`: older phones;
- `android-latest.json`: version, sizes, SHA-256 fingerprints and download addresses. It is also copied to
  `apps/web/public/android-latest.json`, which the site's download page and the app's update check read.

## 5. Publish

1. Upload the two APKs to the `--base-url` folder. Options that keep personal names out of the link:
   - a GitHub organisation with a neutral name (free; create a release and attach the APKs);
   - any static host or object storage with a neutral domain (for example Cloudflare R2 with a custom domain).
     Avoid committing APKs to this repo: they bloat git history forever and every site deploy would carry them.
2. Commit `apps/web/public/android-latest.json` and deploy the site. `/download` then shows the new version, and the
   installed apps show "Update available" on their next start.

## What users see

They allow their browser to install apps once, and Play Protect may warn about an unrecognised developer (normal for
apps outside the Play Store). The `/download` page explains this and lists the SHA-256 of each file.

## Moving to the Play Store later

Same app id (`app.swarmplay`) and the same key work for Play: run `./gradlew bundleRelease` in `apps/mobile/android` for
an `.aab`, enrol the key in Play App Signing, and fill in the Data safety form (no account, local storage only, IP
visible to peers in Nearby, Nostr relays used to introduce devices).
