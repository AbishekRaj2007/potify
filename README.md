# Swarmplay

A web music player with **no server, no database and no accounts**. Songs are served by a swarm of listeners' browsers (WebTorrent over WebRTC), backed by an optional always-on seeder and an HTTP web seed. Each device is its own database: it keeps a verified copy of the catalog, its cache, its settings and its listening stats locally. It works with 0 or 1 users and gets cheaper as peers join.

> Legal content only. A track is only listed if it carries a license and a source link, and the catalog is a signed list from a publisher you chose to trust. See [`catalog/README.md`](catalog/README.md).

![Swarmplay home page](docs/screenshots/home-queue.png)

The interface follows the look and feel of Apple Music, with translucent "liquid glass" surfaces, a red accent and light and dark appearances that follow your system (our own logo and wording, no Apple assets): see [`docs/ui.md`](docs/ui.md).

## How it works

```
   publisher (you)                                        every listener's device
 +-------------------+   signed catalog.json (https)   +------------------------------------+
 | catalog/seed.json |-------------------------------->| verify with the pinned public key  |
 | + channel key     |   (any static host / GitHub)    | keep it in IndexedDB, search locally|
 +-------------------+                                  | blocklist -> purge cached files     |
                                                        +------------------+-----------------+
                                                                           | play a song
           fetch order:   1. local cache (OPFS)  ->  2. peers (WebRTC)  ->  3. web seed (HTTP)
                                                                           |
        +--------------+     peers announce / scrape      +----------------+-----------------+
        | WS trackers  |<-------------------------------->| WebTorrent + CacheManager          |
        +--------------+  (counts only: who has what)     | verified by piece hashes + SHA-256 |
        +--------------+                                  +------------------------------------+
        | optional     |  always-on seeder keeps every song available
        | seeder / R2  |
        +--------------+
```

- **Catalog = signed manifest.** Ed25519-signed JSON: tracks (with license + source), a blocklist, a sequence number (anti-rollback). Devices pin the channel's public key; an edited or wrongly-signed manifest is rejected and entries missing a license are ignored.
- **Availability** comes from the swarm itself: the tracker is asked how many peers hold each song.
- **Several sources per song.** An entry may list up to 8 signed mirrors of the identical file. Each device ranks hosts by its own measured speed and failures and probes the best one, starting a backup only if it is slow (hedging); a source that serves wrong bytes or fails mid-song is skipped. The publisher dashboard can mirror a song on the site itself and flags songs with fewer than two working links (`docs/decisions.md` 0037-0039).
- **Smarter playback.** The device learns which song a listener usually plays next (a small Markov chain over its own plays, never sent anywhere) and warms it up on unmetered connections. Loudness is measured by the publisher (ITU-R BS.1770), signed into the catalog and used to turn loud songs down, an optional crossfade overlaps songs, and the next song is loaded on a second audio element shortly before the end so it starts with no gap (`docs/decisions.md` 0040-0043).
- **Takedown** = the publisher adds the file's hash to the blocklist and re-signs; devices purge it on their next update.
- **Reports** open the channel's `reportUrl` (a GitHub issues page or a `mailto:` link).
- **Requests** go to a local wishlist and download automatically once a peer has the song.
- **Stats** are computed on your device from your own plays, and can be exported as JSON for research.

Every downloaded byte is checked (torrent piece hashes, then SHA-256 against the signed catalog) before it is cached or shared. Every cache write goes through `CacheManager`, which enforces a hard cap (`usage <= cap`, property-tested), never evicts pinned or currently-playing tracks, and scores eviction by recency, frequency and rarity.

## Your own music (private) and the welcome flow

On first visit a welcome card offers to **add a music folder** (or skip) then asks whether to **join the nearby lobby** and whether to **join the public swarm**. All are explicit choices. The folder shows up on **My music** with titles/artists read from the files' tags (ID3, MP4, FLAC, Ogg/Opus; file names as a fallback) and plays straight from the files: it is **private**, nothing is uploaded and nobody else can see it. To share, select songs and give their license, license link and source once for the batch, and tick the rights confirmation; only those songs go to the nearby lobby. Chrome/Edge remember the folder between visits (the browser asks permission again); other browsers keep the list for the current visit.

## Cover art

Covers are read from the pictures embedded in your audio files (MP3, M4A, FLAC), shrunk to a small square on your device and shown everywhere a song appears; files without one keep a generated gradient. Shared songs carry their cover inside the file, so whoever downloads a song gets it too. Nothing is looked up online. Songs you already had get their covers filled in automatically (or press **Look for covers** on My music), My music says why a song has none (no picture inside, or an Ogg/Opus file), and the lock screen shows the cover too. **Settings → Clear everything** removes songs, covers, the folder list and what you shared. Details: `docs/decisions.md` 0026 and 0027.

## Recommendations (on your device)

Home suggests songs from what you play, like, skip and hide: **Jump back in**, **Because you played X**, **More from artists you play** and **Popular in the swarm**, each card saying why it is there. It is computed in your browser from your own history; nothing about your listening is sent anywhere, and there are no accounts. Press the heart to like a song (see **Liked songs** in the sidebar), the ✕ on a suggestion for "not interested", and see what Home learned on **Stats**. **Settings** has a switch to turn suggestions off and a reset. Songs already on your device or shared by several people get a small boost because they start sooner. Details and trade-offs: `docs/decisions.md` 0029.

## Duplicate songs

Identical files from different people are one song: the swarm identity comes from the file's hash, so they join the same swarm and the list shows one row with "shared by N people". Sharing a song someone already shares tells you that you now help serve it. Different encodes of the same song are separate files and stay separate. Details and trade-offs: `docs/decisions.md` 0028.

## Public swarm and networks that block torrents

Peers find each other two ways: BitTorrent trackers, and **Nostr relays over plain HTTPS** (so a firewall that blocks torrent trackers, like many Fortinet setups, does not stop sharing; WebRTC itself must still be allowed). Songs have one global room each, so a device that wants a song meets whoever has it, on any network.

**Join the public swarm** (opt-in, on the Nearby page or the welcome card) to see songs other people choose to share publicly. You are placed in a room automatically (rooms hold about 24 devices and new ones open as people arrive). What you see there is **unverified**: each song lists a license and source, nobody has checked them, and you can block any sharer. Sharing a song publicly is a separate per-song choice, off by default. Members can see each other's IP addresses. Details and trade-offs: `docs/decisions.md` 0022 and 0023.

## Nearby: share on the same wifi (no hosting at all)

Open **/nearby** and click **Join the lobby**. Everyone who joins from the same wifi lands in the same room: anyone can **share a song** (each with its license, source link and a rights confirmation) and anyone can **play what others share**. The catalog and the audio move straight between the devices; nothing is uploaded and nothing is hosted. A song is available while some device that has it keeps its tab open.

How devices find each other: the browser asks a public STUN server for the network's public address and uses a _hash_ of it as the room name; a public tracker introduces devices that arrive at the same room. Limits: it needs internet for that introduction, wifi that isolates devices from each other (some guest/public networks) blocks it, and people behind one carrier-level shared address (some mobile/ISP connections) can end up in a room with strangers. Songs from the lobby are trust-on-first-use (not pinned in advance), so they are shown separately from the library and you can **Forget** or **Block** any publisher.

## Android app

`apps/mobile` is a React Native CLI app for Android with the web app's look (same icons, colours, tab bar and player bar). It loads the same signed channel, with the channel key built into the app, plays songs from the hosted copy in the background with notification controls, and saves songs offline through the same `CacheManager` rules (space reserved first, SHA-256 checked, never above your limit). It looks like the web app (colour field, glass, five tabs, Home shelves with on-device suggestions) and joins the same **Nearby** lobby as browsers on your wifi: it plays what they share, straight from their devices, and shares back the songs it holds. Like the web app, it turns loud songs down with the loudness signed into the catalog (Settings, Sound, "Even out volume"). Adding your own files from the phone comes next. How to run it: `apps/mobile/README.md`. Details: `docs/decisions.md` 0031 and 0032.

## Adding songs to the public library (no terminal needed)

Open **/publish** in the app. Create (or import) your channel key, name the channel, add songs (MP3, M4A, FLAC, WAV, ALAC, OGG or WebM; MP3, AAC and FLAC are shared exactly as they are, and ALAC, WAV, OGG and WebM are converted to lossless FLAC in the browser, so quality is never reduced; each with its license, license link, source link and a rights confirmation), then **Export**. Either click **Publish to GitHub** (one commit through GitHub's API; with your Vercel project connected to the repo, the site redeploys by itself, so no terminal at all), or pick your project's `apps/web/public` folder (Chrome/Edge) or download the files. The page writes a signed `catalog/default.json`, the audio and the `.torrent` files. Listeners get the update once the site redeploys. The key is stored only in your browser: use **Download key backup**. The terminal tools below do the same job for scripted workflows; use one or the other for a given catalog.

## Quick start

Requirements: Node >= 22, pnpm 10, ffmpeg (only to convert your own audio files). The repo ships no music, so first publish a catalog of licensed tracks (`catalog/README.md`).

```bash
pnpm install
pnpm catalog:keygen     # once: your channel's signing key (private half is git-ignored)
# add licensed tracks to catalog/ (see catalog/README.md), then:
pnpm catalog:publish    # hash files, build .torrents, sign the catalog
pnpm tracker            # local WebSocket tracker on :8000   (terminal 1)
pnpm seeder             # always-on seeder for the library    (terminal 2)
pnpm dev                # web app on http://localhost:3100    (terminal 3)
```

Open <http://localhost:3100>. The player bar says whether a song came **from your device**, **from the swarm** or **from the web seed**. In development, "Swarm debug" shows peers, the piece map and bytes by source per play. Settings lists your catalog channels (you can subscribe to others by address + public key).

pnpm blocks dependency install scripts by default; `pnpm-workspace.yaml` allow-lists only `node-datachannel` (native WebRTC for the Node seeder), `esbuild`, `sharp` and `unrs-resolver`. If the seeder cannot load `node-datachannel`, run `pnpm rebuild node-datachannel`.

## Commands

| Command                                                               | What it does                                                                                            |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `pnpm dev` / `pnpm build`                                             | Web app (dev server on :3100 / production build)                                                        |
| `pnpm seeder`, `pnpm tracker`, `pnpm relay`                           | Always-on seeder; local WebSocket tracker; tiny local Nostr relay (tests, `NEXT_PUBLIC_NOSTR_RELAYS`)   |
| `pnpm catalog:keygen` / `:publish` / `:sign` / `:build` / `:validate` | Publisher tooling: key, build+sign, sign only, torrents+hashes, license check                           |
| `pnpm test`                                                           | Unit, property, manifest-signing and real-swarm integration tests                                       |
| `pnpm test:e2e`                                                       | Playwright against a production build + local tracker + seeder (generates its own throwaway test tones) |
| `pnpm sim -- --all --nodes 20`                                        | Swarm simulator (`--mode browser` drives real Chromium)                                                 |
| `cargo test`, `cargo run --release --bin swarmplay -- --help`         | The Rust port of core, simulator and seeder (`docs/rust-port.md`)                                       |
| `pnpm lint && pnpm typecheck`                                         | Must pass before every commit                                                                           |

## Results

Numbers marked **model** come from the deterministic simulator (real cache logic over a modeled network); **measured** numbers come from real browsers on one machine over loopback, so they say little about WAN latency.

| What                                                             | Result                                                                                           | Source                                                                |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| Time to first audio, seeder only                                 | **~0.7-1.0 s** (acceptance: < 2 s)                                                               | measured, Playwright                                                  |
| Browser B downloads from browser A (no seeder, web seed blocked) | all bytes from the peer, **0 from the web seed**, playing in ~0.85 s                             | measured, Playwright                                                  |
| Saved song plays with the network disabled                       | passes                                                                                           | measured, Playwright                                                  |
| Tampered / wrongly-keyed catalog                                 | rejected (also when the saved copy is edited in IndexedDB)                                       | measured, Playwright + unit tests                                     |
| Tracker scrape (availability)                                    | counts peers per song from a real tracker                                                        | integration test                                                      |
| Cache invariant `usage <= cap`                                   | holds over **10,000** random operation sequences per eviction policy                             | property test                                                         |
| Corrupted piece                                                  | detected by piece hashes and by the SHA-256 check (retried from the web seed once, never cached) | integration test, real WebTorrent                                     |
| Start time with a slow, sleeping primary and two mirrors         | p95 **4.3 s → 0.25 s** with ranked, hedged source choice vs fixed order                          | model, [`docs/sim-results-sources.md`](docs/sim-results-sources.md)   |
| Instant song starts with next-song prediction                    | **67.7% → 69.8%** (queue warm-up alone → plus confident guesses), 7 MB extra per 100 plays       | model, [`docs/sim-results-prefetch.md`](docs/sim-results-prefetch.md) |
| Relay (TURN) traffic per 30 MB song, 8 or 20 peers               | **−62 to −64%** with locality-aware peers, and no extra playback stalls                          | model, [`docs/sim-results-locality.md`](docs/sim-results-locality.md) |
| Library page Lighthouse (mobile)                                 | performance **98**, accessibility 100, best practices 96, SEO 100                                | measured (taken before the DB removal)                                |

Swarm model, 20 nodes with churn, throttled uplinks and ~18% NAT-restricted peers ([`docs/sim-results-20.md`](docs/sim-results-20.md)); with 30 nodes the no-backup "uploader leaves" scenario reaches 100% availability ([`docs/sim-results-30.md`](docs/sim-results-30.md)). At 20 nodes it does not (92-94%): replicas alone need about 30 regular listeners. The simulator still includes the replica controller as a _research model_ (it spreads songs onto volunteers' donated storage); the shipped app has no central component to run it, so it is not part of the app. Peer-offload and latency values are modeled; do not quote them as measurements.

## Repository layout

```
apps/web         Next.js PWA: local catalog, player, P2P transport, offline library, stats
apps/seeder      Node: library seeder, dev tracker, catalog builder + signer
crates           Rust port of packages/core, packages/sim and apps/seeder (docs/rust-port.md)
apps/mobile      Android app (React Native CLI): catalog, player, offline saving; shares packages/core
packages/core    Framework-free logic: manifest signing/verification, CacheManager, TrackFetcher, scrape, metrics
packages/sim     Swarm simulator (model + Playwright runner)
catalog          seed.json (your tracks), channel.json (name, report address), blocked.json, license rules
deploy           systemd unit for the seeder, capped coturn config (files only, nothing deployed)
docs             decisions.md (ADR log), simulation results
```

## Status

The app is complete locally and **not deployed** (it is static-friendly: any host that serves the Next.js app plus your signed `default.json`, audio and `.torrent` files works).

Open items: **real licensed tracks** (the catalog is empty), **Firefox/Safari** testing and the AAC-vs-Opus verification (`/spikes/format`), **locality-aware peer choice**, the **demo video**, and re-running the Lighthouse check after the DB removal. Ed25519 in WebCrypto needs a recent browser (Chrome 137+, Firefox 129+, Safari 17+).

## Known constraints

- Tabs in the background are throttled; seeding is best effort and only while the app is open. iOS Safari is the most restrictive.
- WebRTC exposes IP addresses to peers (privacy notice in Settings; sharing can be switched off).
- Roughly 15-20% of peers may need a TURN relay; the optional TURN fallback is hard-capped (`deploy/coturn`).
- There is no instant central takedown: removal depends on the publisher re-signing and devices updating.
- Without any seeder, a song is only available while some peer or web seed holds it.
