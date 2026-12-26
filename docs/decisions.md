# Decisions

Short ADR-style log. Newest at the bottom. Each entry: what we chose, why, and the trade-off.

## 0001 Canonical audio format: AAC in M4A, 128 kbps (provisional)

Plan.md left Opus vs AAC to the Phase 0 spike. **Chosen: AAC-LC in an MP4 (M4A) container with `+faststart`.**

- Why: AAC/M4A plays in every mainstream browser including Safari and iOS; Opus-in-Ogg/WebM historically does not (Safari support is recent and patchy). One format means one swarm, so "works everywhere" outranks Opus's ~25% smaller files.
- `+faststart` moves the `moov` atom to the front, so playback starts after the first pieces arrive instead of needing the end of the file.
- Trade-off: ~1.2 MB/min instead of ~0.7 MB/min, so the free R2/OPFS budgets fill about 1.7x faster.
- **Verification status:** Chromium was exercised end to end (Playwright). Firefox and Safari were **not** run in this environment. `/spikes/format` prints `canPlayType` results; open it in Safari and Firefox to confirm before treating this as final. The upload pipeline and `FormatProbe` make switching to Opus a contained change (`CANONICAL_CONTAINERS`, ffmpeg args, `format` column).

## 0002 WebTorrent v3, loaded as a prebuilt ESM bundle

CLAUDE.md mentions WebTorrent v2; the current release is 3.0.x. The browser bundle (`webtorrent/dist/webtorrent.min.js`) and its streaming worker (`sw.min.js`) are copied into `apps/web/public` by `scripts/copy-vendor-assets.mjs` and loaded with a runtime `import()`.

- Why: it keeps WebTorrent's Node-oriented dependency tree out of Turbopack/webpack entirely and satisfies "browser-only code stays client-side" (rule 3a). The same approach is used for the ffmpeg.wasm wrapper, whose computed worker URL the bundler cannot follow.
- Trade-off: the vendored files are generated (git-ignored) and the bundle has no tree-shaking.

## 0003 In-flight downloads live in memory; the cache is written only through CacheManager (Spike C)

WebTorrent's default browser store (`fsa-chunk-store`) writes straight into OPFS under its own names. That bypasses `CacheManager`, so the invariant `usage <= cap` (rule 4) could not hold.

- Decision: swarm sessions use an in-memory chunk store (`memory-store.ts`; tracks are <= 30 MB). After the whole file passes its SHA-256 check, `BrowserTrackCache.store` calls `CacheManager.reserve` (evicting as needed), writes the bytes, then `markComplete`. Seeding from cache uses a custom read-only store (`blob-chunk-store.ts`) that slices the cached Blob lazily, with `skipVerify` because the bytes were already verified.
- Trade-off: a half-finished download is lost if the tab closes (no resumable partial pieces), and a download needs RAM equal to the track size. Acceptable for ~1 MB tracks. Plan.md's "purge incomplete downloads older than 24 h" is still implemented in `CacheManager` for reservations.
- The OPFS write path falls back to IndexedDB blobs when OPFS writes are unavailable (older Safari has no `createWritable` on the main thread).

## 0004 CacheManager semantics

Choices that go beyond the plan's wording, all covered by property tests (10k random sequences x 2 eviction policies):

- `usage` counts reserved bytes of incomplete downloads, and `usage <= cap` after every operation.
- Operations that would force a violation are **refused** instead of silently breaking a rule: pinning more than the cap, lowering the cap below pinned+protected bytes, or reserving when everything evictable is already gone (`does-not-fit`: stream without caching). A failed reserve evicts nothing.
- `reserve` on an existing entry can only **promote** (donated < hot < pinned). The property test found that re-requesting a pinned track as `hot` used to demote it.
- A protected (playing/queued) `donated` track is promoted to `hot`, so an un-evictable track never sits inside the evictable donation budget.
- The donated pool is a sub-budget **inside** the total cap. Donations never evict the user's own tracks; the user's tracks can evict donations.
- All mutations are serialized through a queue so concurrent calls cannot interleave between "check" and "write" (also property-tested).

## 0005 (superseded by 0016) Schema additions to plan.md section 4.1

- `tracks.torrent_url`: a first peer cannot fetch torrent metadata from an empty swarm, so the `.torrent` is hosted next to the web seed.
- `requests.notified` (Phase 6) and table `replica_assignments` (Phase 7: durable "please fetch X" messages).
- Column-level privileges on `tracks`: clients may insert/update only user-owned columns. `web_seed_url`, `torrent_url`, `status` and `play_count` are server-written. This is defense in depth on top of RLS, and it blocks pointing `web_seed_url` at an internal host to make the seeder fetch it (SSRF). Seeder also keeps a URL allow-list.
- Torrent name is always `<sha256>.m4a`, never a user-chosen file name.
- `blocked_hashes` is readable by clients **only the `sha256` column**, so every client can refuse banned hashes without seeing moderation reasons.

## 0006 (superseded by 0016) The replica controller runs in the seeder, not an Edge Function

Plan.md allows either. The controller needs a continuous Realtime Presence subscription, which serverless functions cannot hold, and the seeder is already an always-on host. It also publishes itself as presence entry `seeder:main`, so the logic can tell "durably backed up" from "peers online". A side effect: its minute-by-minute database queries keep a free-tier Supabase project from pausing for inactivity.

## 0007 (superseded by 0016) Uploads: presigned PUT to R2; dev stand-in without R2

Bytes go browser -> R2 directly through presigned URLs bound to the exact content length, so no audio flows through a serverless function. Object keys derive from the SHA-256. When R2 is not configured, a development-only route (`/api/dev-storage`, hard-disabled in production) stores files under `apps/web/.data` so the whole flow is testable locally. Track promotion `pending -> active` is done by the seeder after a full ffmpeg decode check (fails closed), with a manual admin approve/reject fallback.

## 0008 Content Security Policy (connect/media-src loosened by 0016)

Static policy in `next.config.ts` (no nonces, so pages stay cacheable) with an allow-list `connect-src` built from configuration (Supabase, trackers, web-seed origin, TURN) instead of `https:`/`wss:` wildcards. Trade-off: `script-src` needs `'unsafe-inline'` for Next's inline bootstrap scripts; a nonce-based policy would make every page dynamic. `'wasm-unsafe-eval'` exists only for ffmpeg.wasm.

## 0009 (superseded by 0016) Rate limiting is per-instance and in-memory

`RateLimiter` (token bucket) protects Route Handlers from casual abuse; keys are user ids or an anonymous bucket, never IPs. On serverless each instance has its own memory, so it is best-effort. A shared limiter (e.g. Upstash) is the upgrade path if abuse appears.

## 0010 Development ports and E2E

The dev/E2E web server runs on **3100** (port 3000 is commonly taken). The E2E suite runs against a **production build** (with `NEXT_PUBLIC_DEBUG_PANEL=1` so peer telemetry is readable): the dev server's HMR socket stops offline pages from hydrating, which would test dev-server behavior instead of what users get.

## 0011 No sample data in the repo

The starter catalog is empty. A script that synthesized placeholder CC0 tracks was removed on request. Real tracks need a human to verify each license page (`catalog/README.md`); `pnpm catalog:validate` enforces the fields. The E2E specs and the README's measured results used those placeholders, so the specs need licensed tracks (the titles they use) to run again.

## 0012 Simulator: model vs browsers

`packages/sim` has two modes and results must say which one they come from.

- **Model** (default, deterministic from a seed): real `CacheManager`, presence rules and replica-controller tick, with a modeled network (churn, uplink caps, NAT reachability, latency). Fast enough for unit tests. Its numbers are model outputs, not measurements.
- **Browser** (`--mode browser`): N real Chromium contexts against the running stack, measuring bytes by source and time to first audio from each tab's telemetry. On loopback the HTTP web seed is effectively instant and WebTorrent uses it in parallel, so measured peer offload is low unless the origin is throttled (`--throttle`).

## 0013 Dependencies (CLAUDE.md rule 6; Supabase, AWS, ffmpeg, create-torrent and pglite were removed by 0016)

| Package                                                      | Where          | Why it earned a place                                                                   |
| ------------------------------------------------------------ | -------------- | --------------------------------------------------------------------------------------- |
| next, react, react-dom                                       | web            | Framework chosen in plan.md                                                             |
| tailwindcss, @tailwindcss/postcss                            | web            | Styling chosen in plan.md                                                               |
| zustand                                                      | web            | Player state, chosen in plan.md                                                         |
| webtorrent                                                   | web, seeder    | P2P transport, chosen in plan.md (browser bundle + Node seeder)                         |
| create-torrent, parse-torrent                                | web, seeder    | Build the `.torrent` and read its infohash (no platform equivalent)                     |
| @supabase/ssr, @supabase/supabase-js                         | web, seeder    | Auth cookies for server components; Realtime Presence; chosen in plan.md                |
| @aws-sdk/client-s3, s3-request-presigner                     | web            | R2 is S3-compatible; signing requests by hand is error-prone                            |
| @aws-sdk/client-s3                                           | seeder         | Delete R2 mailbox copies in the replica controller                                      |
| @ffmpeg/ffmpeg, @ffmpeg/core                                 | web            | Browser transcoding to the canonical format (plan.md Phase 5)                           |
| memory-chunk-store                                           | seeder         | In-memory chunk store for the Node test transport                                       |
| bittorrent-tracker                                           | seeder (dev)   | Local WebSocket tracker so browsers and the seeder can find each other without internet |
| @playwright/test                                             | web, sim       | E2E and the browser simulator (plan.md testing strategy)                                |
| fast-check                                                   | core (dev)     | Property tests required by CLAUDE.md                                                    |
| vitest, tsx, typescript, eslint, prettier, typescript-eslint | dev            | Tooling chosen in plan.md                                                               |
| @electric-sql/pglite                                         | db tests (dev) | Runs the real migration SQL in-process so RLS is proven without a Docker Postgres       |
| fake-indexeddb                                               | web (dev)      | Unit-test IndexedDB code in Node                                                        |

## 0014 Accepted risks and known gaps

- `pnpm audit` reports one high advisory for `ip` (SSRF mis-categorization in `isPublic`), reached through `webtorrent > torrent-discovery > bittorrent-tracker`. No patched release exists. We do not call `ip.isPublic` for any trust decision. Re-check on each WebTorrent upgrade.
- WebTorrent bundles Node-style libraries; the vendored browser build is not independently audited.
- Only Chromium was tested (see 0001). Safari/iOS limits listed in CLAUDE.md still apply: web seeding is best effort and only while the app is open.
- WebRTC exposes peer IP addresses; the privacy text is in Settings.

## 0015 Formatting protection for user-authored docs

`plan.md` and `CLAUDE.md` are listed in `.prettierignore` so the formatter never rewrites them.

## 0016 No database, no accounts: the device is the database

Replaces the Supabase/R2 backend of plan.md Phases 4-7 (requested: no cloud, no sign-in).

- **Catalog:** an Ed25519-signed manifest per _channel_ (`core/manifest.ts`). Devices pin the channel's public key, verify every download, keep the verified copy in IndexedDB (re-verified on load, so tampering with storage doesn't work), and search locally. A monotonic `seq` stops rollback. Entries without an allowed license, license URL and source URL are dropped, which keeps hard rule 1 enforced on the client.
- **Trust model:** the key is the trust anchor, not the web address. Trade-off: the CSP must allow any https origin for manifests and web seeds (0008), which is safe because nothing from the network is trusted without a signature or hash check.
- **Moderation:** the manifest carries a blocklist of SHA-256 hashes; the union across subscribed channels applies to everything, and cached/seeded blocked files are purged. A channel can only ever remove content. Reports open the channel's `reportUrl`. Trade-off: no instant central takedown.
- **Availability:** the tracker is queried (`core/scrape.ts`, WebSocket scrape) for peers per infohash, replacing Realtime Presence. A tracker only returns counts; it cannot list songs, which is why the signed catalog exists.
- **Requests** are a local wishlist, fulfilled when a scrape shows peers. **Stats** are a local play log (bounded to 2000 entries) with JSON export, replacing `play_events` and the metrics dashboard.
- **Uploads, accounts, admin, mailbox, replica controller** were removed: anonymous uploads would have removed all copyright and abuse protection, and the controller needs a central presence service. Contributions now go through the publisher, who adds tracks and re-signs. The replica logic stays in `packages/core` only as a tested research model for the simulator.
- **Seeder** now only seeds the library; the dependency on Supabase and the AWS SDK is gone.
- IndexedDB schema v2 adds `channels`, `wishlist` and `play_log` (the unused `outbox` is dropped).
- **E2E** generates throwaway test tones and a test channel at run time and removes them afterwards; the repo still ships no music.
- The accepted `ip` advisory (0014) is unchanged. Ed25519 WebCrypto needs a recent browser.

## 0017 In-app Publish tool

`/publish` does the publisher's work (what `catalog:publish` does) in the browser, so adding songs needs no terminal and no server.

- **Key:** an Ed25519 pair generated in the browser and stored in IndexedDB (extractable on purpose, so it can be backed up and so a CLI key can be imported). Trade-off: anyone with access to the browser profile or a leaked backup can publish as the channel. The page says so and offers a backup download.
- **Songs (superseded by 0030, which keeps the original quality):** AAC in `.m4a` is used as-is (recognised by the file's `ftyp` header, never its name). MP3, WAV, FLAC, OGG and WebM are recognised by header and converted in the browser to AAC-LC 128 kbps with ffmpeg.wasm (self-hosted under `/ffmpeg`, ~30 MB, fetched only when a conversion is needed). Anything else is refused. Dependencies re-added for this: `@ffmpeg/ffmpeg` and `@ffmpeg/core`. The CSP gains `'wasm-unsafe-eval'` for it, and nothing else. Each song requires a license from the allowed list, a license link, a source link and a rights confirmation; the export self-verifies with the same `verifyManifest` listeners use, so an invalid entry cannot ship.
- **Packaging:** torrent named `<sha256>.m4a`, rebuilt at export time with the _current_ hosting address so the web-seed URL inside the torrent is right. `seq` is always greater than any previously exported value (anti-rollback for subscribers).
- **Output:** plain files via the File System Access API (Chromium) or individual downloads. Pointing it at `apps/web/public` makes the app host its own audio as a web seed; that is fine for a small catalog but is bound by the host's bandwidth, so larger libraries should use an object store or CDN (set the audio address).
- **Continuing:** "Load" fetches a published catalog and accepts it only if signed by the imported key. Audio for such songs is not re-exported unless it is still in the browser.
- The page is public (anyone can open it and make their own channel); it grants no authority over anyone else's catalog, because trust is only through the key a listener pinned.
- Dependencies re-added to the web app for this: `create-torrent` and `parse-torrent` (build a torrent and read its infohash in the browser).
- E2E covers publish -> export -> a fresh browser subscribing (accepted under the right key, rejected under another), an MP3 being converted and added, and a non-audio file being refused.

## 0018 Publish to GitHub from the browser (no terminal)

The Publish page can commit the exported files straight to a GitHub repository with the Git Data API (blobs -> tree -> one commit -> ref), which GitHub allows cross-origin. With the Vercel project connected to that repository, the commit redeploys the site, so adding a song needs no terminal and no server of ours.

- **Token:** the user supplies a fine-grained personal access token limited to one repository with "Contents: Read and write". It is used only for requests to `api.github.com`, is **not stored unless "Remember" is ticked**, and the page recommends a short expiry. Trade-off: while remembered, anyone with the browser profile can change that repository.
- **Safety:** access is checked first (fail fast), the branch is moved with `force: false` (a concurrent push makes GitHub refuse, rather than being overwritten), and errors map to actionable messages.
- **Limits:** GitHub blobs max 100 MB, and repositories should stay small, so this suits a modest library; for more, host audio in object storage and set the audio address. Each publish is a commit plus a Vercel redeploy (about a minute).
- **Branch:** Vercel's production branch could not be changed through its API, so the repository's branch was renamed `master` -> `main` to match it (and CLAUDE.md). Publishing targets `main` by default.
- Tests: unit tests for the commit sequence, base64 safety and error mapping; an E2E test runs the real page against a mocked GitHub API and checks one commit with the right paths, a signed manifest, no force-push, and that the token is not persisted by default.

## 0019 The nearby lobby: same-network sharing with no hosting

Devices that share a network meet in a room and trade songs directly. Requested: "users on the same wifi can publish songs and access others' songs, seeded over the wifi".

- **Finding "the same wifi":** browsers cannot see their network or broadcast to neighbours, so devices need a meeting point. Each device learns its network's public IPv4 from a STUN server (`getPublicIPv4`), hashes it into a room id, and every device seeds an identical 1-byte torrent named after the room. Same room name => same infohash => the tracker introduces them. Trade-offs: needs internet for the introduction; a router that isolates clients blocks direct connections; carrier-grade NAT can put strangers in one room; IPv6-only networks can't be detected (the page says so instead of guessing); the hash of an IPv4 is guessable, so the tracker can in principle learn which networks are using the app. WebRTC prefers direct local paths, so the audio normally stays on the LAN, but this is not enforced.
- **Catalog exchange:** a WebTorrent wire extension (`swarmplay_lobby`) carries JSON signed manifests in 12 KB chunks (`core/lobby.ts`). Hostile peers are assumed: message size (300 KB), chunk counts, pending messages, nearby publishers (50) and tracks per publisher (300) are all capped, and malformed data is ignored. A device relays a catalog only if it was newer than what it had, so gossip cannot loop. Tested with real WebTorrent clients.
- **Trust relaxation (deliberate, and the only one):** hard rule 5 pins a channel's key. In the lobby nobody has a key in advance, so a catalog is accepted **trust-on-first-use**: its signature must verify against the key it names (integrity, anti-rollback per key), and every entry still needs an allowed license, license URL and source URL, and audio is still checked against its SHA-256. It does not prove the publisher is honest. Mitigations: nearby songs are a separate list (never mixed into the library), they cannot block anything (only subscribed channels' blocklists apply), the page says nobody has checked them, and users can Forget or Block a publisher (block persists).
- **Songs by torrent id:** a nearby song has no hosted `.torrent`, so it is fetched by magnet link (metadata comes from the peer that has it) and the learned `.torrent` is saved so the device can seed it after reloading. Shared songs are kept in the pinned pool so they are not evicted while being shared. They have no web seed: they live only in browsers that hold them.
- **Opt-in:** nothing contacts STUN or a tracker for the lobby until the user clicks Join; once joined it rejoins automatically on later visits until they leave.
- **Identity:** sharing creates a signing key in the browser (the same one the Publish page uses). Songs shared nearby are excluded from hosted exports.
- Tests: unit tests for framing/limits; a real two-client WebTorrent integration test (including a client in another room hearing nothing); an E2E where one browser shares, another on the same "network" sees and plays it from the first with zero web-seed bytes, a third on another network sees nothing, and Block removes the publisher. E2E uses an address override (`localStorage swarmplay.lobbyAddress`) so it does not depend on STUN; real STUN detection was checked separately.

## 0020 Welcome flow, private local library, batch-licensed sharing

Requested: on entry, add a whole music folder (or skip) and have everyone join one lobby by default, listing everyone's songs.

- **What was built:** a first-visit welcome card (add a folder or skip, then a lobby prompt), a private "My music" library read from the chosen folder, and a "share selected songs" step on that page.
- **What was deliberately NOT built:** sharing every file in a folder with everyone automatically. A personal music folder is almost always commercial, copyrighted music, so automatic distribution would be a copyright-infringing sharing network, with nobody able to check or remove it. That is a line on its own (and the reason hard rule 1 exists); it does not depend on the rule being written down. Sharing therefore stays a deliberate step: select songs, give a license, license link and source once for the batch, and confirm the right to share. The batch attestation fits the legitimate case (a folder of Creative Commons / public-domain albums) with one form instead of one per song. It cannot verify the claim: the same limits as per-song sharing apply (Forget/Block, nearby songs are separate and trust-on-first-use).
- **Lobby by default?** Not silently. Joining tells a public STUN server and tracker (via a hash) which network you are on, so the welcome flow asks once ("Yes, join nearby" / "Not now"). Choosing yes is remembered and the lobby is rejoined automatically on later visits, which gives the "everyone is in the same lobby" behaviour for people who opted in.
- **Tags:** a small dependency-free reader (`core/tags.ts`) for ID3v2, MP4 atoms and Vorbis/Opus/FLAC comments, with filename fallback. Untrusted input: lengths are bounds-checked, text is cleaned, and truncated/hostile data is tested not to throw.
- **Local playback:** files are played from a Blob URL of the file itself, bypassing the swarm, cache and play log (they are private, so not counted). The file is resolved first in the click handler so the browser may show its permission prompt.
- **Persistence:** with the native folder picker (Chromium) the folder handle and the track list are stored in IndexedDB; after a visit the browser asks to re-allow reading. With the compatibility input (Firefox/Safari, tests) files exist only in memory, so a reload clears the list.
- **Bug found by the E2E test:** opening My music replaced a just-picked in-memory folder with the (empty) saved list; `load()` now keeps a folder chosen in the same visit.
- Tests: tag parser unit tests (MP3 v2.3/2.4/UTF-16, M4A with the index at the start or end, FLAC, Opus/Vorbis, truncated and hostile input); E2E for the welcome flow, tag-based listing, local playback, the lobby choice being remembered, privacy of the folder (a lobby peer sees nothing), sharing refused without the rights confirmation, and a lobby peer playing a shared song from the sharer.

## 0021 Spotify-style interface

Requested: make the web app look like Spotify's web player. Built in 11 small steps (tokens, shell, player bar, song table, home, search, song page, library pages, forms, queue/toasts/phone layout, polish).

- **Inspired, not copied.** The layout, spacing, colours and interaction patterns follow the original (rounded panels on a black canvas, three-column player bar, hover-to-play rows, shelves of cards, coloured browse tiles). The logo, font, wording and artwork are not Spotify's: the mark is our own, a system font stack replaces the proprietary typeface, and cover art stays hash-generated gradients. Using the real logo or marks would imply an affiliation we don't have.
- **Dark only.** The original has no light theme, so the light variant was dropped; this removes a second set of tokens to keep in sync.
- **Tokens, not one-offs.** All colours live in `globals.css`. A token named `base` collided with Tailwind's `text-base` (it set `color: black` on every text-base element), so it is `canvas`. Raw hex values remain only for page tint colours (the coloured headers).
- **Stable accessible names.** The browser tests find controls by their names, so the redesign kept them (and added a `data-testid` on table rows because Home now shows a song in several places).
- **Bugs found while checking pages in a real browser** (not UI bugs, but real): the `play_log` IndexedDB store had never been created, so play stats were silently never recorded; and the folder picker rendered different HTML on server and client. Both fixed with a schema bump to v5 and a test that every store exists.
- Screenshots in `docs/screenshots` are taken from the running app with the dev-only controls hidden.

## 0022: A second peer path that does not use BitTorrent (Nostr relays + WebRTC)

**Context.** Firewalls such as Fortinet block BitTorrent trackers (and their signalling), so devices on those networks never found each other and the Nearby lobby stayed empty. The HTTPS web seed kept working, so playback was fine; only device-to-device sharing broke.

**Decision.** Add `trystero` (Nostr strategy). Peers meet through Nostr relays (`wss://` on 443, like normal web traffic), then move data over a direct WebRTC data channel.

- Songs: one room per song (`song:<infohash>`). Holders join the rooms of the songs they cache; a downloader asks the first peer that answers for the whole file. The SHA-256 check still gates what is cached or played, so a lying peer cannot poison the cache.
- Nearby lobby: also joins a Nostr room named from the hashed network address, running the same `LobbyNode` through an `RtcWire` adapter (`packages/core/src/rtc.ts`). The torrent route stays on beside it; either one is enough.
- Fetch order: cache, then peers, then web seed, as before. The Nostr path is tried first only for tracks with no web seed (nothing else could serve them) or when a tracker probe says torrents are blocked here; otherwise it would add seconds of discovery to every cold play.
- The public address lookup falls back to an HTTPS service when STUN (UDP) is blocked.

**Trade-offs.** The whole file comes from one peer and plays once it has fully arrived (no streaming or multi-peer swarming). Public relays are rate-limited and can disappear; a relay sees the room name (a song's infohash, or the hash of a network address). A firewall that also blocks WebRTC defeats this path, and only an HTTPS relay server would help then. One new dependency: `trystero`, for relay signalling and WebRTC room handling, which we would otherwise have to write ourselves.

## 0023: The public swarm (opt-in, one logical lobby split into automatic rooms)

**Context.** Nearby only connects devices on one network. The goal is that anyone, anywhere, who opts in shares one pool of songs, without picking rooms or sharing codes.

**Decision.**

- Songs already have global per-song rooms (0022), so any device that holds or wants a song meets the others regardless of network. What was missing was discovery of what other people share.
- New: a public lobby for signed catalogs, split into numbered rooms ("shards", `public:0`, `public:1`, ...). `PublicSwarm` (core) joins shard 0; once its peers have connected, `decideShard` moves it up if the room is full (cap 24, because a WebRTC mesh gets heavy beyond a few dozen peers) or back down when its room has emptied and the lower one has space. Pure rule plus a coordinator tested with a fake world.
- Opt-in everywhere: a welcome-card choice and a Nearby-page section; off until chosen. Sharing a song publicly is a separate per-song choice, off by default; a song's license, source and rights attestation are required exactly as for nearby sharing.
- Strangers get stricter handling than nearby: at most 100 catalogs and 100 songs per catalog (nearby: 50 and 300), a per-peer token bucket on catalog messages, a separate "public" list on Home and in Search, an "unverified" label, and a Block button. A catalog from your own network outranks the same publisher heard publicly. Subscribed channels' blocklists still apply to everything; public publishers cannot block anything.
- Manifests are still verified (signature, license and source per entry, rollback protection). That proves a catalog is intact and from its key, not that the publisher is honest.

**Trade-offs.** Public members can see each other's IP addresses (inherent to WebRTC), and the notices say so. Shards are best-effort: two devices that start at the same moment can both land in a nearly full room, and catalogs only spread inside a shard (songs do not depend on it). Public Nostr relays rate-limit and come and go, so the relay list is configurable (`NEXT_PUBLIC_NOSTR_RELAYS`), and E2E tests use a tiny local relay (`pnpm relay`) instead of the internet so they are deterministic.

## 0024: No links to type when sharing songs

**Context.** Sharing on Nearby asked for a license link and a source link per batch. The rule (CLAUDE.md, hard rule 1) is that every shared song records a license and a source; it says nothing about how they get filled in.

**Decision.** The license link comes from the chosen license (`LICENSE_URL` in core: the canonical Creative Commons / public-domain text), so it is never typed. The source is a choice: "My own music" records the fixed marker `self:own-work` (`SELF_SOURCE`); "Free-licensed music from elsewhere" shows one link field. The marker is not a URL and manifest verification accepts exactly that string besides http(s) links (tested: `self:other`, other schemes and empty sources are still dropped). Rights are still confirmed with a checkbox for every batch. `artist-granted` is not offered in this form, because it has no canonical text to link. The answers are remembered per device, so repeat imports need no typing.

**Trade-off.** "Own work" is a claim by the sharer with nothing to check it against, exactly as a pasted link would have been; it is shown on the song page as "The sharer's own work (they confirmed they have the right to share it)", and the block/report tools apply as before.

**Update (one-time question).** The license sheet is now asked only the first time someone shares, and the answers (license, own music or a source page, and the rights confirmation) are remembered on the device ("Change the license I share under" brings the sheet back). After that, adding songs is picking files or a folder and nothing else. Public sharing is no longer a tick in the import flow: the public swarm section has one switch, "also offer the songs I share on Nearby to everyone in the public swarm", off by default. The rule itself is unchanged: every shared song still records a license, a source and a confirmed right to share.

## 0025: Apple Music look with liquid glass (replaces the Spotify-style UI)

Requested: change the theme entirely to Apple Music, with liquid glass. Built in 8 small steps (tokens, controls, shell, player, cards and lists, overlays, icon and docs).

- **Inspired, not copied.** Same rule as 0021: no Apple logo, artwork or wording; our own mark; the system font stack stands in for San Francisco.
- **Tokens first.** Every colour is a CSS variable with a dark and a light value (following the system), so components use `text-fg`, `bg-surface` and `text-accent` instead of raw colours and both appearances work.
- **Glass is a utility, with fallbacks.** Blur and saturation are expensive on weak GPUs and unreadable without backdrop-filter, so glass falls back to a more opaque fill without support and when the user asks for reduced transparency.
- **Player on top.** On desktop the player is a glass toolbar along the top (Apple Music's layout); on phones it is a floating mini player above a glass tab bar. Accessible names are unchanged, so the tests did not need to change.
- **Component classes in the components layer**, so utilities (`hidden`, `md:grid`) can override them; an unlayered `.icon-btn { display: grid }` once beat `hidden`.

**Update: stronger glass.** The first pass looked flat because the colour field only touched the corners and the glass had no edge light. Now the field is four larger, brighter blobs that drift slowly, and each glass surface has a top-left sheen, an inner glow and a gradient specular rim (a masked gradient border, so it follows any radius). The rim pseudo-element means `.glass` is `position: relative`; utilities such as `fixed` still override it because the classes live in the components layer. A true refraction (SVG displacement of the backdrop) was left out: it only works in Chromium and is costly.

**Update: water on hover.** Glass reacts to the pointer: a soft light follows it across the surface, a ripple ring spreads from where the pointer enters or presses, and small glass and buttons wobble like a drop of water. `GlassFx` only sets CSS variables (`--mx`, `--my`) and a class; all drawing is CSS in `.glass::before`, using registered custom properties (`@property`) so the ring radius and the light can animate. Browsers without `@property` simply skip the ripple. Ripples and the wobble are skipped for reduced motion.

## 0026: Cover art comes from inside the audio file

**Context.** Covers were generated gradients. We wanted real covers without a server, without extra hosting and without a lookup service.

**Decision.** Read the picture already embedded in the file (MP3 ID3 `APIC`, M4A `covr`, FLAC PICTURE), in the same bounds-checked pass as the title and artist (`parseCover` in core, tested including hostile input). The bytes are accepted only if they really start like a JPEG, PNG or WebP (the tag's own type field is never trusted), and are re-encoded in the browser to a 256px square JPEG (`toThumbnail`), so the original bytes are never shown. Thumbnails live on the device in the `covers` store (schema v6), keyed by the same seed the gradient uses; `Cover` shows the picture when there is one and the gradient otherwise.

- **Capture points:** when a folder is scanned (your own songs), when a song is added to share (read from the original file), and after a verified download (so peers' songs get covers too). Capture runs one at a time in the background and never blocks or fails an add.
- **It travels inside the file.** No catalog field or extra transfer is needed: whoever downloads a song gets its cover with it. Because sharing converts MP3/FLAC/WAV to M4A, the thumbnail is muxed back into the converted file as `covr` (falling back to audio-only if that fails).
- **Not done:** Ogg/Opus covers (they span several Ogg pages), an online lookup for files without art (it would leak song names and add a licensing question; it could be an optional button later), and a backfill for songs cached before this change (they get a cover when next downloaded or added).

**Update (0027): finishing covers.** Three gaps from 0026 were closed.

- **Backfill.** `backfillCovers` runs once per visit in the background and fills in covers for songs already on the device: your music folder (without ever asking the browser for folder permission by itself; the "Look for covers" button on My music may prompt) and the saved/cached songs (read from the blob store, which is a read, not a cache write). Songs with a cover are skipped, so it is safe to repeat.
- **Why a gradient.** `coverReason` (core) classifies a file as `found`, `no-picture` (a format we read, nothing inside) or `unsupported-format` (Ogg/Opus/WAV); a picture that cannot be decoded or is too large counts as `unreadable-picture`. A small tally on My music shows the counts, so a gradient is explained instead of silent. It only classifies; it never returns picture bytes.
- **Clear everything is complete.** It used to clear only the cache, leaving covers, the folder list, shared songs, the wishlist and Nearby people behind. `wipeLibraryData` clears those too (tested). Kept on purpose: settings, the sharing identity key and the built-in channel (they are not songs). Removing a single song now removes its cover, unless the Publish tool still holds the same audio file.
- **Lock screen.** The Media Session (already wired for play/pause/next) now uses the song's own cover as its artwork, falling back to the listed cover and then the app icon, and refreshes if the cover arrives after the song started.

## 0028: Duplicate songs from several sharers

**Question.** If user 2 adds a song user 1 already shared, is it stored twice?

**What the code already did.** `buildTorrent` names the torrent after the file hash and uses a fixed piece size, so identical bytes always produce the identical infohash. Two people sharing the same file therefore join the same swarm and the catalog already showed one row (`derive` keyed by infohash). Each device also keeps a song once in its cache. A second copy on another device is a replica, which is the point of the swarm, not waste.

**Decision.** Keep that, and close the two small gaps.

- **Count the sharers.** `collapseListings` (core, tested) gives one row per song plus the number of different sharers; the song list shows "shared by N people" when N is more than one. The count spans subscribed, nearby and public channels and drops when a sharer is forgotten.
- **Tell the person.** When a song you share is already listed by others, the result says "N were already shared by others, so you now help serve them" instead of silently adding a duplicate.

**Deliberately not done.**

- _Skip announcing a song someone else already announced._ Each sharer's listing is redundancy: if the first sharer leaves, your listing is what lets newcomers find the song. It also keeps each sharer's own license claim.
- _Merge the same sha256 under different infohashes._ Nothing proves which swarm is the real one, and hiding one entry could hide the only working copy (a hostile sharer could announce a real song's hash with a dead infohash first). The download is verified against the sha256 anyway.
- _Match different encodes of one song_ (an MP3 and a FLAC, or other encodes). It needs audio fingerprints or a title/artist/length guess, which can wrongly merge real songs. If wanted later, group them under one entry and let the person pick a version rather than deleting anything.

**Not verified.** Whether two people converting the same MP3 get byte-identical M4A output. If not, they are different files (different hash), shown as two rows. M4A files that are shared as they are always match.

## 0029: Recommendations, computed on the device

**Question.** Can Home suggest songs without accounts, a server or a database, and without learning anything about the person that leaves their device?

**Decision.** Yes: the whole recommender runs in the browser from signals the person created by listening, and nothing about it is ever sent anywhere. The logic is in `packages/core/src/recommend` (framework-free, so it is unit- and property-tested without a browser); the web app only gathers signals and draws shelves.

- **Signals.** Counted plays (the existing 30 s rule), hearts, skips and "Not interested". A skip is leaving a song by your own choice after really starting it but before it counted as a play (`isSkip`: under 30 s, or before halfway for songs shorter than a minute; auto-advance and mis-taps never count).
- **Profile.** Rebuilt from the signals each time (no stored model). Each signal has a weight (play 1, like 3, skip -0.8, hide -5) multiplied by a recency factor that halves every 30 days, so taste drifts. Scores are kept per artist, album and song. "Not interested" affects only that song: hiding one song must not turn a liked artist into a disliked one (a test caught this).
- **Scoring.** Taste (artist, album, song, each compressed with a signed log so twenty plays are not twenty times one), minus a repeat penalty that halves every 3 days, plus a small fast-start boost: songs already on the device, or shared by several people, start sooner. The boost is capped at "plenty" (five sharers) so popularity cannot crowd out taste. This is the part specific to a peer-to-peer player.
- **Shelves.** Jump back in, Because you played X, More from artists you play (at most two per artist), Popular in the swarm. A song appears in one shelf only; a shelf needs at least two songs; a new listener gets only the swarm shelf, because with no history there is nothing personal to say. Every card carries a "why this" line built only from facts in the profile ("You've played Band One 2 times", "Shared by 3 people"). Songs from the public swarm keep their "unverified" label.
- **Stable on screen.** History is read once when Home opens, so a shelf never reshuffles while a song plays; new plays show the next time Home opens. Ordering is deterministic (ties break by infohash) and independent of arrival order (property-tested).
- **Control.** A Settings switch turns suggestions off, "Reset what Home learned" forgets plays and skips (hearts are kept: they are a list the person keeps on purpose), "Clear everything" also clears plays, skips and hearts, and Stats shows "What Home has learned" with real counts so it is not a black box.
- **Storage.** Schema v7 adds `likes` (a snapshot of the song, so liked songs list even when no catalog has them) and `feedback` (skip/hide events). Plays now also record artist and album; older plays get their artist from what the device still knows.

**Not done, on purpose.**

- _"People who liked X also liked Y."_ It needs everyone's listening in one place, which contradicts the no-accounts, no-database design and leaks what people listen to. If ever wanted, it should be opt-in with very coarse counts, after a privacy decision.
- _Audio analysis (tempo, key, mood)._ Heavy in a browser; the tags already carry most of the value.
- _Learning from the whole catalog's popularity._ Only the sharer count is used, and only as a small tie-breaker.

**Limits.** With a small library there is little to suggest, and a new listener sees only the swarm's popular songs. Tags are only as good as the files' tags: songs with no artist teach the profile nothing about taste.

## 0030: Keep the original quality (no lossy re-encoding)

**Question.** Converting every upload to AAC 128 kbps (0001) lowered the quality of lossless files and re-compressed MP3s. Can a song be shared without losing quality, in every format?

**Decision.** Yes: the bytes the publisher adds are shared untouched whenever every browser can play them, and everything else is converted only to a lossless format.

| Added file    | Shared as          | Quality                                          |
| ------------- | ------------------ | ------------------------------------------------ |
| AAC in `.m4a` | `.m4a`, untouched  | unchanged                                        |
| MP3           | `.mp3`, untouched  | unchanged (never re-encoded)                     |
| FLAC          | `.flac`, untouched | lossless                                         |
| ALAC (`.m4a`) | FLAC               | lossless (Chrome cannot play ALAC)               |
| WAV           | FLAC               | lossless, about half the size                    |
| Ogg, WebM     | FLAC               | no further loss (Safari cannot play all of them) |

- **Schema.** `AudioFormat` is now `aac | mp3 | flac | opus`. The torrent's file name is `<sha256>.<ext>` (the extension picks the Content-Type for the service-worker stream and the web seed). Old entries are `aac`, and `aac` keeps `.m4a`, so existing infohashes do not change. Manifest validation accepts the new formats and bitrates up to 10 000 kbps (hi-res FLAC).
- **Detection** is by header, never by file name (`planFor` in `lib/publisher/sniff.ts`). ALAC is found by the `alac` sample entry inside the `.m4a`.
- **Verified.** ALAC to FLAC and WAV to FLAC decode to identical samples (24-bit, 96 kHz, hashed with ffmpeg); E2E proves FLAC and MP3 are stored byte for byte and ALAC and WAV come out as FLAC.

**Trade-offs.** FLAC is about 5-10 times larger than 128 kbps AAC (roughly 25-40 MB a track): downloads take longer, fewer songs fit under the cache cap, and mobile data use goes up. The 100 MB per-file limit is unchanged. Files shared untouched keep their tags (artist, comments, embedded cover), where conversion used to strip them: the person adding a song should know that.

**Not verified.** Firefox and Safari playback of FLAC (the format table says they support it; only Chromium was run). The in-browser converter's output was checked with native ffmpeg, which is the same code as the wasm build but not the same binary.

## 0031: An Android app with the React Native CLI, HTTP-first

**Question.** Can Swarmplay have a native Android app built with the React Native CLI, using "the same backend" and the same UI?

**Decision.** Yes, in `apps/mobile`, with one honest correction: there is no backend or API to reuse. The "backend" is the signed catalog, the hosted audio (web seed) and the shared logic in `packages/core`, and the phone uses all three. Version 1 is **HTTP-first**: it plays songs from the hosted copy and saves them offline, and does not yet share songs device to device.

- **Same rules, shared code.** Catalog verification, `CacheManager` and search come from `packages/core` (search moved there from the web app for this). The phone follows CLAUDE.md rules 4 and 5 like the web app: a catalog is accepted only if signed by the pinned key, older catalogs are refused (rollback), the saved copy is re-verified on every start, space is reserved through `CacheManager` before a download, and a file whose SHA-256 or size does not match is deleted.
- **The key is pinned in the app** (`src/config.ts`), not read from the website's `channel.json`: the phone has no origin to trust, and a compromised site cannot swap the key. Changing the channel key needs an app update.
- **Web Crypto on Hermes.** React Native's engine has no `crypto.subtle`. A small shim implements only what core needs to _read_ (SHA-256, Ed25519 verify) with @noble, and refuses everything else. Tests sign a catalog with real Web Crypto and verify it through the shim.
- **Same look.** The web's dark theme tokens, the same 30 SVG icons (ported path for path), the cover gradient formula, the floating glass tab bar and player bar. React Native 0.88 draws CSS gradients and box shadows natively, so no extra UI libraries.
- **Audio: react-native-video, not react-native-track-player.** Track-player (last release March 2026) is written for React Native's old architecture: on 0.88 it failed to compile, then failed to load (its methods return a coroutine `Job`, which the new architecture reads as synchronous), then crashed through `ReactNativeHost` and Android 14's foreground-service rules. Patching further would have meant maintaining a fork. react-native-video (maintained, Media3/ExoPlayer) plays the https web seed or a saved file, in the background, with notification controls; the queue lives in a small JS store, and one hidden player sits in the app root like the web's `<audio>`.
- **Monorepo wiring.** Metro watches `packages/core` and the pnpm store; Jest transforms pnpm's `.pnpm` paths; Gradle needs `@react-native/gradle-plugin`, `@react-native/codegen` and `hermes-compiler` listed in the app (pnpm only links direct dependencies); the root lint rules cover the app (the template's own eslint 8 / prettier 2 setup was removed).

**Options considered.** A Capacitor wrapper would have kept WebTorrent/WebRTC and the exact UI for little work, but it is a web view, not the React Native app that was asked for. Full P2P in React Native from the start needs `react-native-webrtc` and a torrent implementation that has no proven React Native port; it is the next phase, not the first.

**Verified.** 31 Jest tests (shim against real Web Crypto, catalog rules, offline saving with the real CacheManager, queue rules, app shell). A release APK built with Java 17 and the Android SDK, installed on an Android 16 emulator: it starts, fetches the live channel from swarmplay.vercel.app, verifies the signature on the device and shows Home, Search, Offline and Settings.
**Not verified.** Playing and saving a real song (the live channel has no hosted songs), notification and lock-screen controls, a physical phone.

**Not done yet.** Device-to-device sharing (since added, see 0032), the public swarm, WebTorrent, publishing, embedded cover pictures, iOS. With today's channel (no hosted songs) the phone shows an empty catalog; songs that exist only peer-to-peer show as "not hosted yet".

## 0032: Nearby on the phone, and the web app's look

**Question.** The phone app (0031) looked plainer than the web app and had no Nearby. Can it match the web's look, and join the same Nearby lobby as browsers?

**Decision.** Yes to both.

- **Look.** The web's colour field (four blurred lights), liquid glass (sheen, bright top rim, soft shadow), the top bar, the five phone tabs (Home, Search, My music, Nearby, Settings), Home's greeting and shelves (Liked songs, Recently played and core's on-device suggestions with their honest reason line), the "Browse all" licence tiles, hearts, a song page and an always-visible player bar. React Native 0.88 draws gradients and inset shadows natively; the one thing it cannot do without a native library is the web's backdrop blur, so the glass is slightly more opaque instead. The phone keeps the same listening record as the web (a play counts after ~30 s of real audio, leaving early by choice is a skip), so suggestions follow the same rules.
- **Nearby, same protocol as the web.** The phone runs trystero (the web's version) over react-native-webrtc: the same app id, Nostr relays, room names and actions as the web's torrent-free path, so phones and browsers on one network meet in one room. The lobby logic is core's (`LobbyNode`, `RtcWire`, room from a hash of the public address). The web also meets peers through torrent trackers; the phone uses only the relay path, which browsers already support.
- **What trystero needed.** SHA-1 and AES-GCM (16-byte IV) were added to the crypto shim (@noble/ciphers, @noble/hashes), secure random numbers come from react-native-get-random-values, and two browser-only globals get stand-ins (`addEventListener` as a no-op, a UTF-8 `TextDecoder`). Tests prove AES-GCM output is byte-identical to real Web Crypto in both directions and that tampered messages are rejected.
- **Same safety rules.** Catalogs heard nearby are trust-on-first-use, verified, limited (50 people, 300 songs each), rollback-safe, blockable, and filtered by the channel's blocklist. A song fetched from a peer is kept only if its SHA-256 and size match, through CacheManager (as an evictable played song); blocked songs are never fetched or shared. Songs on the phone are offered back to the lobby while it is joined.

**Verified on an Android 16 emulator with the web app in a browser on the same Mac:** both joined the same room (`cf42bd`), connected directly, the browser's signed catalog reached the phone, and tapping the song fetched it from the browser over WebRTC, verified it and played it. 47 Jest tests cover the shim, catalog intake, peer saving, base64 and the STUN address parser.

**Limits.** In the emulator a direct connection took minutes (the emulator sits behind its own private network and cannot resolve Chromium's mDNS `.local` addresses); real phones on real wifi are expected to connect faster but were not tested. The web only shares while its tab is visible or playing, so a background browser tab will not send songs (seen during testing). Sharing from the phone (adding your own files) is the next phase; the phone only re-shares songs it already holds. Not tested on a physical phone.

## 0033: Shared cloud storage in ButterDB

**Question.** Channel songs only play if a peer or the web host has them. Can one common store give every listener (web, Android, iPhone) a guaranteed source, for free, without adding a server, accounts or a database?

**Decision.** Yes: a single ButterDB bucket (S3-compatible, bytes kept in the owner's Telegram account) holds the channel's songs and `.torrent` files, readable by anyone over https. Full plan: `docs/cloud-storage-butterdb.md`; setup: `docs/guide/cloud-storage.md`.

- **Publisher-only writes.** `pnpm catalog:push-butterdb` uploads `<sha256>.<ext>` and `<sha256>.<ext>.torrent`, then re-signs the catalog. The key lives in `~/.swarmplay/butterdb.json` (outside the repo, must be mode 0600). Tracks without a license and source are refused (rule 1).
- **No app changes.** The catalog's `webSeedUrl`/`torrentUrl` now point at the bucket; apps already fetch cache, then peers, then web seed, and verify SHA-256 (rule 5), so a damaged or swapped object is never played.
- **No new dependency.** SigV4 on Web Crypto (`packages/core/src/s3`), tested against Amazon's published vectors. The client is publisher-side only: no secret reaches a browser or phone (rule 3).
- **Content-addressed names** make re-runs skip stored files and make overwriting an existing song impossible. Rebuilding a `.torrent` with the new web seed URL keeps the infohash (it covers only the pieces); the command aborts if it ever changes.
- **Trade-offs.** The store is only up while the owner's machine and tunnel are; then songs fall back to peers and offline copies. One Telegram account serves everyone, so heavy use may be rate-limited (the same command can target R2 instead). ButterDB is beta: keep the original files.

## 0034: Local publisher dashboard

**Question.** The ButterDB admin app cannot open our S3 server's bucket (it only opens projects it made itself and has no S3 listener or access keys). How does the publisher see and manage the shared song store without putting a key in a browser or adding server code to the deployed app?

**Decision.** A small local web page, `pnpm dashboard` (`apps/seeder/src/dashboard/`), served only on `127.0.0.1:3200`. Plan: `docs/publisher-dashboard.md`.

- **Screens:** Songs (bucket joined with `seed.json` and the signed catalog, with a state per song and a play button), Add song (upload and sign), Health (ButterDB, public address, CORS, storage, last signing), Takedown (blocklist, optional delete).
- **Keys stay server-side.** The page never receives the ButterDB key or the channel key. The deployed web app gains no server code, so rule 3 and the no-server design are unchanged.
- **Access control.** Loopback bind, `Host` allow-list (DNS rebinding), `Origin` check, a random per-run token traded for an HttpOnly SameSite=Strict cookie, and an extra `x-dashboard` header on every change.
- **One code path.** Signing moved to `catalog-sign.ts` and uploads reuse `pushTrack`, so the dashboard and the commands apply the same license, blocklist, SHA-256 and infohash rules. Page text from the bucket or `seed.json` is set with `textContent`, never HTML.
- **Takedown.** The blocklist is the real takedown (devices drop the song on their next catalog update). Deleting from the bucket is optional and needs a key with delete permission; the key we issue has read, list and write only, so delete reports a clear error unless you widen it.
- **No new dependency.** Plain `node:http`, plain HTML and script. Uploads are capped at 150 MB, sent as a raw body with metadata in the query.
- **Song details come from the file.** Choosing a file pre-fills title, artist, album (from ID3v2, MP4/M4A atoms, FLAC and Ogg Vorbis/Opus tags, read by the dependency-free `packages/core/src/audio-tags.ts`, which treats the file as untrusted and never throws), plus duration and bitrate (from the browser's own audio decoder). Nothing is stored until you press upload; license and source are never guessed from tags.
- **Add song needs only a file and a source link.** The license is read from the source page (`dashboard/source.ts`): a `rel="license"` link, or a page that names exactly one supported Creative Commons license (4.0 family, CC0, public-domain mark); anything unclear returns nothing and the form asks for the license, so rule 1 still holds. The page is fetched from the publisher's machine only for public https hosts (loopback, private ranges and redirects into them are refused), 10 s, 1 MB.
- **The source link is optional, the record is not.** Rule 1 still needs every song to say where it came from. With no source link the publisher must tick "This is my own work and I hold the rights"; the song is then recorded with the fixed marker `self:own-work` (core `SELF_SOURCE`, already accepted by the signed catalog and the apps). A real link always wins over the checkbox. `catalog:validate` accepts the marker. The license is still required, and for own work it is picked by hand because there is no page to read it from.

## 0035: One command for the publisher (`pnpm studio`)

**Question.** Publishing needed three things running by hand in separate terminals: `butterdbd`, the Tailscale Funnel and the dashboard. Can the app be the only thing the publisher runs?

**Decision.** `pnpm studio` (`apps/seeder/src/studio/`) does all three: it reuses a running ButterDB or starts one and waits until it answers, checks the Funnel and turns it on if needed, then starts the dashboard and opens it. Ctrl-C stops only what it started. `pnpm studio:login install` adds a per-user launchd agent so ButterDB starts at login and restarts if it stops; `uninstall` removes it.

- **Not re-implementing storage.** Building Telegram storage into Swarmplay would duplicate ButterDB's engine and add a large dependency; orchestrating the existing `butterdbd` gives the same experience with no new dependency.
- **Never touch what it did not start.** A ButterDB already running (by hand or by launchd) is left alone; the installer refuses while a hand-started copy holds the data-directory lock.
- **Limits.** Songs still need this Mac on for first plays; listeners need nothing but the site or the phone app. The dashboard was refactored into `startDashboard()` so both commands share it.

## 0036: Sleep timer

**Question.** Can a listener say "stop playing in 30 minutes" or "stop after this song", like a phone's music app?

**Decision.** Yes: a moon button in the player bar (and on the song page, because phones hide the bar's right-hand controls) with 15/30/45/60 minutes, "End of this song" and "Off".

- **Pure logic in core** (`packages/core/src/sleep-timer.ts`): `checkSleep(timer, now)` answers `none`, `fade` (with a volume factor) or `stop`; property-tested so the factor stays in 0..1, never rises over time, and the stop fires exactly at the end time. The web app's `SleepController` (`lib/player/sleep-controller.ts`) only applies the answer to the `<audio>` element, keeping `PlayerService` readable.
- **Wall-clock end time, not a countdown.** The timer stores `endsAt`. A countdown kept by `setInterval` drifts and stalls in throttled background tabs; comparing with `Date.now()` is right whenever it is checked. It is checked on every `timeupdate` (about 4 times a second while playing) and once a second otherwise.
- **The clock runs while paused**, as on phones: the timer means "stop by 23:30", not "30 more minutes of audio". If playback is already paused when it runs out, it is cleared quietly.
- **Fade out over the last 10 s** on a squared curve (a linear fade sounds like nothing happens and then a drop). The fade lowers the element's volume without changing the stored volume, so the slider does not sink, and the volume is put back when playback stops or the timer is cancelled. Moving the slider during a fade sets the level the fade scales from.
- **"End of this song"** stops when a song ends by itself instead of advancing; it stays on the finished song. It survives manual skips (it means "the song that is playing when it ends"). Both kinds are one-shot and say so with a short notice.
- **Not persisted.** A reload stops the audio anyway, so a timer that survived it would only surprise.

**Not done.** The Android app (it has its own player; the same core module can be reused), a custom duration, and a gentle fade for "End of this song" (the song's own ending is usually fade enough).

## 0037: Several web sources per song (mirrors)

**Question.** A song has one web address (`webSeedUrl`). When that origin is down (the publisher's Mac, ButterDB or the tunnel), a device without a saved copy cannot play it. Proposal: `docs/multi-source.md`.

**Decision.** A catalog entry may list up to 8 `mirrors`: extra http(s) addresses that serve the identical file. Every consumer reads sources through one core helper, `webSeedUrls(track)` (primary first, then mirrors, deduplicated), so the order is the same on the web, the seeder and the phone.

- **Signed, validated, never trusted.** `mirrors` is part of the signed entry. A malformed list (not a list, more than 8, any non-http(s) or over-long URL) drops the whole entry with a warning rather than half-using it. Bytes from a mirror are checked against the catalog `sha256` like any other source; `TrackFetcher` skips a source that served wrong bytes (`SessionOptions.exclude`, `TrackSession.origin()`) and gives each source one chance, so one source behaves exactly as before (one retry).
- **HTTP transport.** HEAD-probes sources in order (4 s each, so a hung mirror cannot stall playback); the first that answers is what the `<audio>` element streams. The full verified download starts there and moves to the next source if it breaks. Trade-off: the probe is sequential, so the worst case before playback is about 4 s per dead source; parallel probing would be faster but would hit every mirror on every play.
- **Player.** If the element fails mid-song on an HTTP source, `nextWebSource()` (pure, core) picks the next untried source and playback resumes at the same position. Cache and swarm streams are not switched.
- **Swarm.** `makeTorrent` writes every source into the BEP-19 url-list (outside the info dict, so the infohash is unchanged), and the browser passes the signed list to `client.add({ urlList })`, which WebTorrent merges with the file's own list. A mirror added after a `.torrent` was built therefore still helps without rebuilding it.
- **Android/iPhone.** https sources only. The player keeps the others as `alternates` and switches on an error; "Save offline" tries each source and keeps the file only once one source's bytes match.
- **Publishing.** `seed.json` gains `mirrors`; `catalog:sign`, `catalog:build` and `catalog:push-butterdb` carry them. The dashboard's Songs screen shows a "Mirrors (n)" button that checks each link (https, reachable, same size) before saving and re-signing. Old catalogs without mirrors behave exactly as before; old app versions ignore the field (the signature covers the raw entry).
- **Not done.** Copying a file into `apps/web/public/audio` as a Vercel mirror from the dashboard (do it by hand and add the link; _since built as "Mirror on site", 0039_); `gateway-sync` still writes only the primary into its `.torrent` url-list (browsers add the mirrors from the catalog anyway).
- **No new dependency.**

## 0038: Pick web sources by measured host health, with hedged probes

**Question.** With mirrors (0037), sources were tried in the publisher's fixed order, so a slow or flaky primary cost every listener time on every play, and nobody could see which host actually served the music.

**Decision.** Each device keeps a small health record per web host (core `fetch/source-score.ts`): successes, failures, an EWMA of time-to-answer (alpha 0.3), and a cooldown after a failure that doubles with each consecutive failure (30 s up to 10 min). `rankSources()` orders a song's sources by expected cost; `raceSources()` (`fetch/source-race.ts`) probes the best one and starts a backup only if it has not answered within 300 ms, or at once if it fails.

- **Per host, not per URL.** Mirrors of different songs on one host share its uplink and its outages.
- **Hedging, not a full race.** Probing every mirror on every play wastes their bandwidth and skews the record; strictly sequential probing lets one hung host cost a full timeout. Hedging costs an extra request only when the leader is slow (Dean and Barroso, "The Tail at Scale"). At most two probes run at once; losers are aborted and not recorded.
- **Never drop a source.** A failing host is ranked last during its cooldown but still tried, so a song whose only source had a blip still plays. Ties keep the publisher order, so a fresh device behaves as before.
- **Stored on the device only.** The web app keeps the record in the existing `settings` IndexedDB store (host origins only, validated on load, capped at 200 hosts, saved in batches). Nothing is sent anywhere. The seeder keeps no record (publisher order).
- **Played from.** `FetchReport.webSources` splits web-seed bytes by host. HTTP counts per source; the swarm transports credit each web-seed wire to its URL via WebTorrent's internal peer list (best effort: "unknown" if a WebTorrent upgrade renames that private field). The Stats page shows the shares (`summarizeSources`).
- **Trade-offs.** EWMA reacts in a few plays but can be fooled by one very fast first sample; the failure penalty (3 s of virtual latency per unit of failure rate) is a hand-picked constant, to tune with simulator runs. Property tests check the ranking is a permutation, deterministic, and never puts a cooling host above a healthy one.
- **No new dependency.**

## 0039: Publish-side safety and source tuning (format check, site mirror, link health, Android ranking)

**Question.** After 0037/0038 a song could have several web sources and listeners picked the best one, but the publisher still had no easy way to add a reliable mirror or to see which songs depended on one link, nothing stopped a file whose bytes were not its declared format, the 0038 constants were hand-picked, and the Android app tried sources in fixed order.

**Decision.**

- **Refuse mismatched files.** Core `detectAudio()` reads a file's real container from its first 16 bytes (fLaC, OggS, `ftyp`, RIFF/WAVE, ID3 or an MPEG frame sync) and `formatMismatch()` says what is wrong and what to do (e.g. "convert WAV to FLAC"). The dashboard's Add song, `catalog:push-butterdb` and the site mirror check it before storing or uploading anything. Why: a WAV listed as FLAC is served with a lying type, which Safari and the phone's player refuse, and the error only shows up for listeners.
- **"Mirror on site".** A dashboard action copies a song into `apps/web/public/mirror/<sha256>.<ext>` (tracked in git, unlike the ignored `public/audio`), checks the copy is the catalog's exact bytes, adds `<SITE_URL>/mirror/...` as a mirror and re-signs. The publisher commits and deploys the file (`docs/guide/site-mirror.md`). `SITE_URL` must be https; files above `SITE_MIRROR_MAX_MB` (default 10) are refused because free static hosts cap file size and bandwidth. Trade-off: the site now serves audio, so its bandwidth is a limit to watch (see below); the alternative, a paid CDN, contradicts the free-tier goal.
- **Link health for the publisher.** `checkSources()` sends HEAD to every song's primary and mirrors from the publisher's machine (4 at a time, 8 s timeout). A link works only with a 2xx answer and the catalog size. The Health tab lists songs with no or one working link first. This is separate from listeners' per-device record (0038): it answers "which songs are one outage from unplayable?", not "which host is fastest for me?".
- **Tuning from the simulator, not by hand.** New scenario `flaky-mirrors` (`packages/sim/src/source-sim.ts`) runs the real core ranking against modelled hosts (a sleeping Mac, a flaky friend's server, a fast site). Ranking cuts start-time p95 from about 4.3 s to 0.25 s compared with the fixed order. A 100 ms hedge adds 64% more requests for no gain and 600 ms is slightly slower, so **300 ms stays**; the failure penalty does not change the results between 1000 and 6000 ms, so **3000 ms stays** (`docs/sim-results-sources.md`). `scoreSource`/`rankSources` accept optional weights so the simulator can sweep them; apps use the defaults. The hedged race is replayed as discrete events, and a test checks it matches core `raceSources`.
- **A consequence the simulation surfaced.** Ranking sends about 98% of web plays to the fastest host. If that is a free static site, its bandwidth runs out first. Not a problem at this catalog size; if it becomes one, spread load among nearly-equal hosts rather than slowing everyone down.
- **Android uses the same ranking.** The phone keeps its own host record (same core functions, `cleanStats`/`trimStats` now shared from core, saved in the app's key-value storage) and orders https sources with it, both for streaming and for Save offline. A streaming start counts as a success with its time. A failed stream, a failed download or wrong bytes count as failures. A completed download is not timed, because a whole-file time would make every host that served one look slow.
- **Smaller files.** `PlayerService` (432 lines) lost mirror fallover (`SourceSwitcher`) and play/skip reporting (`play-report.ts`). The publisher store (605 lines) lost catalog building and signing (`catalog-build.ts`, plain functions with storage and torrent packaging injected, now unit-tested). No behaviour change.
- **Not done.** Spreading load between nearly-equal hosts; the phone has no Stats "played from" view yet; the Mac host still isn't checked automatically on a schedule (the Health tab runs on demand).
- **No new dependency.**

## 0040: Predictive prefetch from an on-device next-song model

**Question.** The player warms up the queue's next song (the torrent's metadata and first pieces) so it starts instantly. When the listener leaves the queue, or the queue ends, the next song starts cold (about 1.2 s in the swarm simulator). Can the device guess the next song well enough to be worth the bandwidth?

**Decision.** A first-order Markov chain over the counted plays the device already keeps (`packages/core/src/predict/next-song.ts`): "after song A, this person played B", with the recommender's 30-day half-life and no link across breaks longer than 20 minutes. After the queue's own warm-up, the web player warms up the model's top guess, if all of these hold (`prefetch-policy.ts`):

- **Confident.** The guess is at least 50% likely and was seen about twice recently (`DEFAULT_CONFIDENCE`). The model must be able to say "I don't know".
- **Better than the queue.** If the queue names a next song, a guess is fetched only if, after this song, the listener plays the guess more often than the queue's song.
- **Cheap and allowed.** Not with data saver, not on metered (`cellular`) or slow (`3g` or worse) connections. Missing Network Information (Safari, Firefox) counts as allowed: those are mostly desktop browsers on fixed lines. Only songs from subscribed, signed channels are guessed, never blocked, nearby or public-swarm songs. One song at a time, cancelled by any skip.
- **No storage cost.** A warm-up is in memory. A song reaches the cache (CacheManager) only if it is actually played.
- **Can be turned off** in Settings > Playback.

**Why a Markov chain and not the recommender.** The recommender answers "what might they like?" (a long list); prefetching needs "what will they play next?", and every wrong guess costs data. A transition count is small, explainable, testable with property tests, and learns from data the device already has. Nothing new is recorded and nothing leaves the device.

**Tuning (simulator, `docs/sim-results-prefetch.md`).** Warming up the queue already moves instant starts from about 52% to 68%. Guessing adds 1 to 4 more instant starts per 100 plays; the cost is data, because guesses are right only 40-50% of the time (often the session simply ends). p 0.5 / weight 2 keeps about half of the loose setting's gain for well under half its extra waste.

**Not done.** Android: the phone streams through ExoPlayer with no shared cache, so there is nothing to warm up without native work (a media cache). Locality or time-of-day context in the model (a second-order chain) waits until there are real listening logs to justify it.

**No new dependency.**

## 0041: Even out volume (signed loudness) and crossfade

**Question.** Songs from different publishers are mastered at very different levels, so a quiet folk song followed by a loud electronic one makes people grab the volume. And the gap between songs is silence while the next one loads.

**Decision: loudness.**

- **Measured once, by the publisher, signed.** Core `loudness.ts` implements ITU-R BS.1770-4 integrated loudness (K-weighting, 400 ms blocks with 75% overlap, -70 LUFS absolute and -10 LU relative gates) as a streaming meter. It is checked against the EBU reference tone (-23 LUFS) and the standard's 48 kHz filter coefficients. The web Publish page measures with the browser's own decoder; `catalog:build` and the dashboard decode with ffmpeg if it is installed (no npm dependency; skipped with a warning otherwise). The value goes into the entry as `loudnessLufs`, covered by the channel signature like every other field. A value outside -70..0 drops the entry, as a malformed mirror list does. Old catalogs and unmeasured songs play as before.
- **Why the publisher and not each device.** Measuring needs the whole decoded song. Every device doing it again would cost CPU and battery for the same number, and a device that has only streamed the first seconds cannot measure at all.
- **Players only turn loud songs down,** to -16 LUFS (`loudnessFactor`). Turning quiet songs up needs Web Audio (an `<audio>` element's volume stops at 1), and Web Audio cannot read a cross-origin web seed that does not send CORS headers. Trade-off: quiet songs stay quiet; nothing ever clips or goes silent because of it.
- **One mixer.** The web element's volume is now listener volume × song factor × fade (`OutputLevel`). The slider never moves on its own, and the sleep timer's fade no longer saves and restores the element volume. Android applies the same factor as the player's volume. Settings > Playback can turn it off on the web.

**Decision: crossfade.**

- **Two audio elements.** The player owns two "decks"; only the active one drives the player, the other plays the outgoing song while it fades. Near the end of a song (`shouldStartCrossfade`: crossfade on, a different next song, not repeat-one, not the end of the queue, not a sleep stop at the end of the song, song at least twice the fade), the playing song is handed to the fader with its fetch still open, the queue advances as if the song ended by itself (no skip is recorded), and the next song loads on the other deck.
- **Equal-power curves, each by its own position.** The outgoing song fades by how much of it is left, the incoming one by how much of it has played (`crossfadeGains`). A next song that takes a moment to load fades in from silence instead of jumping in.
- **The listener always wins.** Pause, skip, seek or another song ends a crossfade at once.
- **Off by default** (0-12 s in Settings > Playback): many people dislike songs blending, and albums meant to be heard gapless are better without it.
- **One player per set of elements.** React runs effects twice in development, which left a second `PlayerService` listening to the same element (harmless with one element, but with crossfade both instances advanced the queue). `PlayerService.dispose()` now removes its listeners and subscriptions, and the provider calls it on cleanup.

**Not done.** True gapless playback (sample-accurate joins) needs Web Audio decoding of whole songs and the CORS limits above. Crossfade on Android needs a second ExoPlayer instance. `PlayerService` is now over 500 lines; the deck handling is the next thing to split out.

**No new dependency** (ffmpeg is an optional tool on the publisher's machine, not a package).

## 0042: Security pins for transitive dependencies

**Context.** After the Next.js upgrade, `pnpm audit` still listed 12 advisories, all in packages we do not depend on directly.

**Decision.** Pin patched versions with `overrides` in `pnpm-workspace.yaml` (pnpm 10 reads them there, which keeps them next to the other install policy, `onlyBuiltDependencies`):

| Package                          | Reached through     | Pin              | Why it is safe                                                |
| -------------------------------- | ------------------- | ---------------- | ------------------------------------------------------------- |
| cross-spawn (1 critical, 2 high) | eslint              | 7.0.6 → ^7.1.1   | same major                                                    |
| ws (high)                        | seeder (WebTorrent) | 8.22 → ^8.23.0   | same major; seeder integration tests pass                     |
| terser (moderate)                | React Native metro  | 5.51.2 → ^5.51.3 | patch release                                                 |
| minimatch (2 moderate)           | typescript-eslint   | 10.2.6 → ^11.0.8 | lint tooling only; the only fixed line is 11, and lint passes |

**Accepted, not pinned:**

- `ip` (high): no fixed release exists; unchanged from 0014.
- `glob` 7 (moderate), through Jest's coverage plugin: the fix is glob 14, a rewrite with a different API. Only used for coverage reports, which this project does not run.
- `css-what` 6 (3 moderate, slow parsing of hostile CSS selectors), through `react-native-svg`: the fix is css-what 8, two majors up inside the Android app. Our SVGs are our own files, never user input.

**Trade-off.** Overrides can drift from what the parent package was tested with. Each pin is a narrow range (only the affected versions are replaced), so dropping it later is one line, and `pnpm audit` in CI shows when a parent catches up.

## 0043: Gapless playback, and the player split into small modules

**Context.** Between songs the player started a fetch and a fresh decoder for the next song: a few hundred milliseconds of silence from the cache, seconds from a slow peer. And `player-service.ts` had grown to 534 lines (0041).

**Decision: preroll.** In the last 15 s of a playing song (plus the crossfade length, if any) the next song is fetched and loaded, paused at 0:00, on the second `<audio>` element (`preroll.ts`, core `shouldPreroll`). When the queue reaches it, by the song ending, by Next or by a click on that song, the player makes that element active and presses play. The E2E test measures 1 ms between the first song's `ended` and the second's `playing` locally (the limit is 200 ms). A crossfade uses the prerolled song too. Setting: Settings > Playback > No gap between songs (on by default).

- **The stats stay honest.** A prerolled song's time to first audio would include the wait for the previous song. `FetchHandle.markRequested()` restarts the clock when the song is actually asked for.
- **Not sample-accurate.** Two media elements cannot join songs to the sample, and AAC files carry encoder padding. Removing that would need Web Audio decoding of whole songs, which web seeds cannot feed without CORS (0041). What listeners hear as a gap, the fetch and decoder start, is gone.
- **Cost.** The next song is fully downloaded 15 s before it plays. If the listener stops right then, it was downloaded (and cached) unplayed. Repeat-one, the end of the queue and a sleep stop never preroll.

**Decision: the split.** By job, each under ~350 lines: `player-service.ts` (public commands), `playback-engine.ts` (loading and element events), `transitions.ts` (preroll and crossfade), `deck-set.ts` (the two elements and which is active), `now-playing.ts` (what one song holds, released in one call), `preroll.ts`. The engine is an abstract base class of the service: the commands and the engine need each other, and a base class keeps that one-directional instead of passing callbacks both ways.

## 0044: Locality-aware peers

**Context.** WebTorrent requests more pieces from faster peers but never looks at how a peer is connected. A peer through the TURN relay spends the relay's capped budget, and a far peer holds a connection slot a closer one could use. `plan.md` left this open because WebTorrent has no peer-selection API.

**Decision.** While a song downloads, every 5 s, read each WebRTC peer's selected ICE candidate pair (`getStats`): the candidate TYPES give the path (both `host` = same network, `relay` = through TURN, otherwise direct) and the pair gives the round-trip time. Core `peersToDrop` then picks peers to disconnect (`torrent.removePeer`), and WebTorrent connects to a peer waiting in its queue:

- relayed peers go once 2 direct or LAN peers have delivered data;
- above 8 peers per song, the worst-connected go (relay, then unknown path, then highest round-trip time);
- never a LAN peer, never one of the 2 fastest right now.

**Trade-offs.** It reads WebTorrent's private peer list (like the web-seed attribution in 0038); if an upgrade renames it, nothing is dropped, so the failure mode is "as before". No addresses are kept or logged, only candidate types and timings. Only the WebTorrent swarm path uses it; the Nostr WebRTC transport and the simulator do not model it yet, so there is no measured gain to report.

## 0045: Locality-aware peers, measured and tuned

**Context.** 0044 shipped the policy without a measurement. This adds one, a fix it showed was needed, and a way for listeners to see the effect.

**Simulator** (`pnpm sim -- --scenario peer-locality`, `docs/sim-results-locality.md`). One song downloaded from a modelled swarm: peers discovered over 20 s, each sending one downloader 20-250 KB/s (direct) or 1-4 MB/s (same network), relayed peers held to coturn's 64 KB/s, peers leaving at random, 10 connection slots. The policy is the real core `peersToDrop`. A download "stalls" if playback (started at 5% downloaded) catches up with it.

**What it showed.** The first version (drop relays once 2 direct peers deliver) cut relay traffic, but in a tiny swarm it dropped a relay that was still needed: for a 30 MB song with 4 peers, stalls went from 1.3% to 4% (1.8% once dropped peers can come back, below). Two changes:

- relays go only once **4** direct or LAN peers have delivered (`minUseful` 2 → 4);
- and only if those peers together send **twice the playback rate** (`neededBps`, from the song's size and length).

Result: no extra stalls in any row, and **62-64% less relay traffic** for a 30 MB song with 8 or 20 peers (smaller cuts for 5 MB songs, none with 4 peers, where every peer is kept).

**Nostr transport.** It downloads a whole song from one peer and took peers in arrival order. It now waits 400 ms after the first peer appears and asks the best-connected one first (the same `compareLinks` order: same network, direct, lowest round-trip time, relayed last). Uses trystero's public `room.getPeers()`.

**Stats.** "Peer connections" shows how bytes from other listeners arrived: same network, direct, through the relay, or not measured (older entries, connections that closed before the first 5 s check). Only connection types are recorded.

**Limits.** The model is not a measurement: real uplinks, tracker behaviour and churn differ, and the tracker's announce interval is assumed: the model offers a dropped peer again after 60 s (`reofferS`). Most 30 MB songs finish in about 16 s, so this barely matters; a 5 s re-offer would add about 20% relay traffic. The rate guard uses instantaneous speeds sampled every 5 s.

## 0046: Player polish: data-saving preload, failed preloads, last peer measurement

**Preload lead when saving data.** Gapless and crossfade load the next song 15 s before the end. With data saver on, or a metered or cellular connection (Network Information API, core `isDataSaving`), the lead is 5 s, so stopping near the end downloads less for nothing. Slow connections keep the 15 s: they need more time, not less. The alternative, a per-connection estimate of how long the next song takes to start, needs a bandwidth estimate the browser does not reliably give; a fixed short lead is simple and errs toward a gap rather than wasted data.

**A failed preload is not handed over.** The idle element can fail to decode the next song while nobody listens to its events. `Preroller.take` now refuses an element with `error` set, and the song loads the usual way (mirror fallover, a clear error message).

**One last peer measurement.** Connection paths were read every 5 s, so a song that downloaded faster counted as "Not measured" in Stats. On completion the swarm transport measures once more (at most 1 s, nobody dropped). The two-browser E2E test now checks the bytes get a path (`lan` there).

**Android "Even out volume".** The phone always applied the catalog loudness; it now has the web app's switch (Settings, Sound), stored on the phone, on by default.

**Tested.** Unit tests for the player's transitions (preroll window, data saver, sleep timer, crossfade handover) and an E2E test that a 4 s crossfade overlaps both songs at partial levels.

## 0047: Core, simulator and seeder ported to Rust

**Context.** The shared logic, the simulator and the publisher and seeder tools have no UI. They are the systems part of the project, and their tests can check a port.

**Decision.** Port `packages/core`, `packages/sim` and `apps/seeder` to a Cargo workspace in `crates/`. The web and Android apps stay in TypeScript. Options, rules, differences and checks: `docs/rust-port.md`.

**Trade-off.** Until the TypeScript seeder is retired, shared logic exists twice and a change must be made in both. In return the always-on seeder is one program without Node, `node_modules` or a native add-on.

**Live seeding.** This was the main risk, because WebTorrent only exists in JavaScript. A seeder needs a small part of it: announce, answer an offer, send blocks. That part is about 1,000 lines in `crates/seeder/src/live`. A trap found with real clients: WebTorrent misses an "unchoke" that arrives in the same message as the handshake, then hangs up after 5 s. So they are sent separately.

**Not done.** The Node seeder stays the default until the Rust one has run against public trackers and real NATs.
