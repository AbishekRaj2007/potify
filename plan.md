# plan.md: Peer-Powered Music Player (web first)

Working name: **Swarmplay** (rename freely).

A music player where the catalog is global and always online, but audio bytes are served by a swarm of users' browsers, backed by a free-tier always-on seeder and web seed so the app works with zero or one user.

---

## 1. Goals and non-goals

### Goals
1. A web app (PWA) that streams music with a normal-feeling player: search, play, queue, pause, seek, offline save.
2. Audio is delivered **cache, then peers, then web seed**, so it works with 1 user and gets cheaper as peers appear.
3. A **hard storage cap** with smart eviction, so the app never exceeds what the user allows.
4. Users can share songs (with a license attestation). Shared songs get backed up so they do not vanish when the uploader goes offline.
5. Honest availability: the UI shows how many peers are really able to serve a track.
6. Everything runs on **free tiers**.
7. Measurable engineering outcomes (peer offload %, time-to-first-audio, cache hit rate) for the portfolio.

### Non-goals (for the web MVP)
- Native iOS/Android apps (later; web first).
- Copyrighted commercial music. **Hard rule:** only CC / public-domain / artist-licensed content.
- Erasure coding, custom libp2p protocol, and recommendation ML (stretch goals, Phase 9).
- Payments, social feeds.

---

## 2. Key decisions (and why)

| Decision | Choice | Reason |
|---|---|---|
| Content legality | CC / public domain / artist-licensed only, license attestation on upload, report + takedown flow, banned-hash list | Avoids the netmirror/flixer failure mode; keeps the project shippable and portfolio-safe |
| Architecture | **Hybrid**: central catalog (metadata) plus P2P audio bytes plus a baseline seeder and web seed | Pure P2P fails with few users and offline owners |
| P2P stack (MVP) | **WebTorrent** (WebRTC) | Chunking, hashing, streaming, web seeds already solved |
| Content identity | Torrent **infohash** for the swarm, plus **SHA-256** of the file for dedupe and the ban list | Infohash is what peers look up; SHA-256 is stable across re-packaging |
| Audio format | One canonical format per track (decided in Phase 0 spike): Opus (~96 kbps) or AAC/M4A 128 kbps fallback | One format means one swarm; multiple bitrates fragment it |
| Catalog / auth | Supabase (Postgres, Auth, Realtime) | Free tier, row-level security, Realtime Presence |
| Mailbox + web seed | Cloudflare R2 (free 10 GB, no egress fees) | Cheap durable backstop; web seeds are native in WebTorrent |
| Always-on seeder | Headless WebTorrent node on Oracle Cloud Always Free VM (or Raspberry Pi) | Guarantees the swarm is never empty |
| Hosting | Vercel (Next.js app) | Free Hobby tier with zero-config Next.js. Hobby is for non-commercial use, so if this becomes a product, move to Cloudflare (OpenNext adapter) or self-host |
| Frontend | **Next.js (App Router) + React + TypeScript**, Zustand for player state, Tailwind | Server components for catalog/search pages, Route Handlers for signed uploads and admin endpoints, one framework for UI and light backend |
| Local storage | IndexedDB (index) + OPFS (audio blobs/pieces) | OPFS is the right place for large binary files; fall back to IndexedDB if unavailable |
| Monorepo | pnpm workspaces | Shared TS core between app, seeder, and simulator |

> Verify current free-tier limits and library APIs (WebTorrent v2 ESM, Supabase, R2, Oracle) in their docs before relying on them; these change.

> **Architecture change (see `docs/decisions.md` 0016):** the project now has no database, accounts, uploads, admin or replica controller. The catalog is a signed manifest each device verifies and stores itself, availability comes from tracker scrapes, and moderation is a signed blocklist. A first-visit **welcome flow with a private music folder** (decisions 0020) and a **Nearby** lobby (`/nearby`, decisions 0019) lets devices on the same network share songs with no hosting. An in-app **Publish** page (`/publish`, decisions 0017) replaces the terminal-only workflow for adding songs. Phases 4, 5, 6 and 7 below describe the original Supabase design and are **superseded**; their checkboxes are kept as history.

> Implementation notes (see `docs/decisions.md`): the canonical format chosen is AAC/M4A (0001); WebTorrent is v3.0.x (0002); a few deliberate schema additions are listed in 0005.

---

## 3. System architecture

```
                      +-----------------------------+
                      |  Supabase (free)            |
                      |  Postgres: catalog, reports |
                      |  Auth, Realtime Presence    |
                      +--------------+--------------+
                                     | metadata + presence
 +------------------+                |               +----------------------+
 | Browser A        |<---------------+-------------->| Browser B            |
 | React PWA        |                                | React PWA            |
 | core: cache,     |<======= WebRTC (WebTorrent) ==>| core: cache,         |
 |  fetch-order,    |        audio chunks            |  fetch-order,        |
 |  presence        |                                |  presence            |
 +--------+---------+                                +----------+-----------+
          |  WSS tracker (signaling)                            |
          v                                                     v
   +--------------+     +-------------------------+     +--------------+
   | WebTorrent   |     | Always-on seeder        |     | Cloudflare R2|
   | trackers     |     | (Oracle Free VM / Pi)   |     | web seed +   |
   | (public/own) |     | holds base library      |     | mailbox      |
   +--------------+     +-------------------------+     +--------------+
```

### Fetch order for any track
1. **Local cache hit** (OPFS): play instantly.
2. **Peers** via WebTorrent swarm.
3. **Web seed** (R2 HTTP URL listed in the torrent's `urlList`): used automatically when peers are missing or slow.

WebTorrent mixes sources, so a track can stream from the web seed while peers join.

### Presence states (the replica controller depends on these)

| State | Meaning | How detected |
|---|---|---|
| `offline` | No heartbeat for 90 s | Heartbeat TTL |
| `idle` | Online, but tab hidden or not allowed to seed | Visibility API + settings |
| `playing` | Audio is actually playing | Audio element events |
| `seeding` | Online and **allowed and able** to serve chunks | Visible or playing, seeding enabled, under bandwidth cap, `saveData` off |

- Heartbeat every 30 s through Supabase Realtime Presence.
- A device counts as a **replica** only in state `seeding` or `playing` with a fresh heartbeat.
- A **play** is counted for popularity only after ~30 s of real audio output.

---

### Next.js specifics (read before Phase 0)

P2P and storage code only works in the browser, so the server/client split must be deliberate:

1. **Client-only P2P.** WebTorrent, OPFS, IndexedDB, and the audio element live only in client components (`'use client'`). Never import them from server components, Route Handlers, or shared server code. Load the P2P layer with `next/dynamic(..., { ssr: false })` or a dynamic `import()` inside an effect.
2. **Persistent player.** Put the audio element and `PlayerProvider` in the **root layout** (a client component), so music keeps playing while the user navigates between pages. If the player lives inside a page, route changes will stop playback.
3. **Server components for the catalog.** Library, search, and track pages fetch from Supabase on the server (fast first paint, good for SEO); play buttons are small client islands that call the player store.
4. **Service worker.** WebTorrent's streaming worker must be served at the site root scope, so place it in `public/` (for example `public/sw.js`) and register it from a client component. Do not use a Next PWA plugin that also generates its own service worker until you have confirmed there is no scope conflict.
5. **Backend endpoints in Next.** Signed R2 upload URLs, admin block/unblock, and report handling are Route Handlers or Server Actions using the Supabase service-role key (server only, never a `NEXT_PUBLIC_` variable).
6. **Supabase auth** via `@supabase/ssr` (cookie-based sessions) so server components can read the user.
7. **Manifest** via `app/manifest.ts`.
8. The Node **seeder** is a separate app (`apps/seeder`) and does not use Next.

---

## 4. Data model

### 4.1 Supabase (Postgres)

```sql
-- profiles (1:1 with auth.users)
create table profiles (
  id uuid primary key references auth.users on delete cascade,
  display_name text not null,
  created_at timestamptz default now()
);

create type track_status as enum ('pending', 'active', 'blocked');

create table tracks (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  artist text not null,
  album text,
  duration_s int not null,
  infohash text not null unique,          -- swarm identity (v1, hex)
  sha256 text not null unique,            -- file hash for dedupe + ban list
  size_bytes bigint not null,
  format text not null,                   -- 'opus' | 'aac'
  bitrate_kbps int not null,
  license text not null,                  -- e.g. 'CC-BY-4.0', 'CC0', 'artist-granted'
  license_url text,
  source_url text,                        -- where it came from (Jamendo/FMA/IA page)
  cover_url text,
  web_seed_url text,                      -- R2 URL, nullable until backed up
  uploader_id uuid references profiles(id),
  status track_status not null default 'pending',
  play_count bigint not null default 0,
  created_at timestamptz default now()
);
create index on tracks using gin (to_tsvector('simple', title || ' ' || artist));

create table blocked_hashes (
  sha256 text primary key,
  reason text,
  created_at timestamptz default now()
);

create table reports (
  id uuid primary key default gen_random_uuid(),
  track_id uuid references tracks(id) on delete cascade,
  reporter_id uuid references profiles(id),
  reason text not null,                   -- 'copyright' | 'malware' | 'other'
  details text,
  resolved boolean default false,
  created_at timestamptz default now()
);

create table requests (                   -- wishlist for unavailable songs
  id uuid primary key default gen_random_uuid(),
  track_id uuid references tracks(id) on delete cascade,
  requester_id uuid references profiles(id),
  fulfilled boolean default false,
  created_at timestamptz default now(),
  unique (track_id, requester_id)
);

create table play_events (                -- anonymized analytics
  id bigserial primary key,
  track_id uuid references tracks(id),
  user_id uuid,
  source_mix jsonb,                       -- {cache, peers, webseed} bytes
  ttfa_ms int,                            -- time to first audio
  created_at timestamptz default now()
);

create table seeder_snapshots (           -- periodic seeder counts from presence
  track_id uuid references tracks(id) on delete cascade,
  seeders int not null,
  captured_at timestamptz default now(),
  primary key (track_id, captured_at)
);
```

Row-level security: anyone can `select` tracks where `status = 'active'`; only the owner can insert or update their pending tracks; `blocked_hashes`, `reports` (resolve), and status changes are admin-only (service role).

> The migrations in `supabase/migrations` implement this schema plus the additions recorded in `docs/decisions.md` 0005 (`tracks.torrent_url`, `requests.notified`, `play_events.rebuffers`, `replica_assignments`, column-level privileges).

### 4.2 Local (IndexedDB)

`local_tracks` keyed by `infohash`:

```ts
interface LocalTrack {
  infohash: string;
  sizeBytes: number;
  complete: boolean;
  pool: 'pinned' | 'hot' | 'donated';
  lastPlayedAt: number;   // epoch ms
  playCount: number;
  addedAt: number;
  seederCountHint?: number; // last known swarm size, for rarity score
}
```

Also a `settings` store (see section 7) and an `outbox` store for events queued while offline.

---

## 5. Cache design

### Pools
- **pinned**: user-saved offline songs. Never auto-evicted.
- **hot**: recently streamed. Auto-managed, LRU/score-based.
- **donated**: a separate budget the user opts into ("donate 200 MB to the network"); filled by the replica controller (Phase 7).

### Cap rules
- User-configurable total cap. Default **500 MB**, minimum 100 MB.
- Also respect `navigator.storage.estimate()`; the effective cap is `min(userCap, 0.5 * quota)`.
- Call `navigator.storage.persist()` after the first pinned song (explain why in the UI).
- Evict at **track** granularity, never mid-piece, so partial files do not linger.
- Before any download: `usage + incoming > cap` triggers evict until it fits. If it still does not fit (everything is pinned), stream without caching and show a hint.

### Eviction score (lowest score is evicted first)

```
recency = exp(-(now - lastPlayedAt) / HALF_LIFE)     // HALF_LIFE ~ 7 days
freq    = log(1 + playCount) / log(1 + maxPlayCount)
rarity  = 1 / (1 + seederCountHint)                  // rare tracks are worth keeping
score   = 0.5*recency + 0.3*freq + 0.2*rarity
```

Weights live in config. Start with plain LRU for the first version (Phase 3a), then switch to the score (Phase 3b), and **benchmark both in the simulator**.

### Safety
- A track currently playing or queued next is protected from eviction.
- Incomplete downloads older than 24 h are purged.

---

## 6. Seeding rules (web)

Seed only when **all** hold:
- User enabled "Help the network" (default **on** for desktop, **off** with `saveData`).
- Tab is visible or audio is playing.
- Upload cap not exceeded (default 5 GB/month, 1 MB/s max, both configurable).
- Connection is not flagged `saveData`; prefer Wi-Fi if `navigator.connection` exposes it (not available in all browsers, so treat it as best effort).

Otherwise: state `idle`, destroy upload slots, keep only downloading.

---

## 7. Settings (MVP)

- Max cache size
- Donate storage (pool size)
- Help the network (seeding on/off)
- Monthly upload cap
- Audio quality tier (if a second tier is ever added)
- Clear cache / Clear everything

---

## 8. Phases

Each phase has **tasks** and **acceptance criteria (AC)**. Do not start the next phase until AC pass.

### Phase 0: Setup and spikes (2-3 days)
Tasks
- [x] pnpm monorepo: `apps/web`, `apps/seeder`, `packages/core`, `packages/sim`
- [x] Next.js (App Router, TypeScript, Tailwind), ESLint, Prettier, Vitest for `packages/core`
- [x] CI (GitHub Actions): lint, typecheck, unit tests *(workflow written in `.github/workflows/ci.yml`; not yet run on GitHub)*
- [x] **Spike A:** in a bare page, WebTorrent streams one CC track from a magnet or torrent with an HTTP web seed into an `<audio>` element (service-worker streaming) *(verified in Chromium via Playwright)*
- [ ] **Spike B:** confirm audio format works in Chrome, Firefox, **Safari** (decide Opus vs AAC) *(AAC/M4A chosen provisionally, `docs/decisions.md` 0001; `/spikes/format` probe page written; only Chromium verified, Firefox and Safari still to check)*
- [x] **Spike C:** WebTorrent with an OPFS-backed chunk store (custom `store` option) *(custom read-only store + decision in `docs/decisions.md` 0003)*
- [ ] Pick 30-50 CC tracks (Jamendo / FMA / Internet Archive), record license + source for each in `catalog/seed.json` *(catalog is empty by request; real tracks need a human to verify licenses, see `catalog/README.md`)*

AC
- Track plays in all three browsers.
- Reloading the page re-plays from OPFS with no network.
- Decision recorded in `docs/decisions.md`.

### Phase 1: Local player MVP (3-4 days)
Tasks
- [x] Catalog loaded from `catalog/seed.json` and rendered by server components (replaced by Supabase queries in Phase 4)
- [x] Root layout holds the audio element + `PlayerProvider`, so playback survives page navigation
- [x] Player UI: library list, search, now-playing bar, seek, volume, queue, shuffle/repeat
- [x] `PlayerService` abstraction (`play(track)`, `pause`, `next`, events) independent of transport
- [x] Media Session API (lock-screen/media-key controls, artwork)
- [x] Plain HTTP streaming from web seed as the temporary transport
- [x] Keyboard shortcuts, responsive layout

AC
- Full playback loop works with HTTP only. Lighthouse performance >= 90 on the library page.

### Phase 2: P2P transport + fetch order (4-5 days)
Tasks
- [x] `TrackFetcher` in `packages/core`: cache, then peers, then web seed (WebTorrent handles mixing)
- [x] Piece prioritization: sequential for the playing track; prefetch next queue item's first pieces
- [x] Integrity: rely on torrent piece hashes; additionally verify SHA-256 of the completed file against the catalog before marking `complete`
- [x] Per-play telemetry: bytes by source (cache/peers/webseed), time-to-first-audio
- [x] Debug panel (dev only): peers, per-peer speed, piece map
- [x] Always-on seeder app (`apps/seeder`): headless WebTorrent node seeding the base library, run on the Oracle VM with a process manager *(app + systemd unit in `deploy/` written; not deployed)*

AC
- With the seeder only: track starts in < 2 s on broadband.
- With 2 browsers: second browser gets > 0 bytes from the first (visible in debug panel).
- Corrupting a piece is detected and retried.

### Phase 3: Cache manager (4-5 days)
Tasks
- [x] IndexedDB index (`local_tracks`) + OPFS blob/piece store
- [x] `CacheManager`: usage accounting, cap enforcement, pool assignment, protect playing/next tracks
- [x] 3a: LRU eviction. 3b: scored eviction (section 5)
- [x] Pin/unpin offline UI, storage usage bar, cap setting
- [x] `navigator.storage.estimate()` + `persist()` integration
- [x] Unit tests: property-based test that **usage never exceeds cap** across random operation sequences (fast-check)

AC
- Property test passes for 10k random sequences.
- Setting cap to 100 MB with 300 MB cached evicts down to <= 100 MB, never touching pinned.
- Offline mode plays all pinned songs with network disabled.

### Phase 4: Accounts, catalog backend, presence (4-5 days) *(superseded by the database-free design, `docs/decisions.md` 0016)*
Tasks
- [x] Supabase project, schema + RLS from section 4, migrations in `supabase/migrations` *(migrations written and tested against real SQL in PGlite; no hosted project created)*
- [x] Auth (email magic link or GitHub) with `@supabase/ssr` cookie sessions; profiles *(not exercised against a live project)*
- [x] Replace static catalog with Supabase queries, plus full-text search
- [x] Presence: Realtime Presence channel, heartbeat 30 s, state machine (`offline/idle/playing/seeding`)
- [x] Seeding rules from section 6; settings UI
- [x] Same account on two devices: both appear as replicas for that account's tracks
- [x] Count a play only after 30 s of real audio (player events), write to `play_events`

AC
- Two logged-in browsers see each other in presence; backgrounding a tab flips it to `idle` within 60 s.
- Killing a tab removes it from presence within 90 s.
- RLS tests prove a user cannot edit another user's tracks.

### Phase 5: Uploads, mailbox, moderation (5-6 days) *(superseded by the database-free design, `docs/decisions.md` 0016)*
Tasks
- [x] Upload flow: select file, validate type and size (max 30 MB), transcode in-browser if needed (ffmpeg.wasm) to canonical format, compute SHA-256, create torrent (`create-torrent`), get infohash *(the ffmpeg.wasm conversion path has not been run in a browser yet)*
- [x] License attestation form (license type, source URL, "I have the right to share this"); required, stored on the track row
- [x] Reject if `sha256` is in `blocked_hashes` or already exists (dedupe; offer "add to my library" instead)
- [x] Mailbox: signed upload to R2 (via a Next.js Route Handler using the R2 S3-compatible API); sets `web_seed_url`; the seeder also pulls the file by infohash
- [x] Track starts `pending`; auto-promote to `active` after basic checks (valid audio, size, duration, not blocked); admin queue for reports
- [x] Report button, `reports` table, admin page (service-role) to block a hash; clients refuse to fetch blocked hashes
- [x] Mailbox eviction job (Phase 7 depends on seeder counts): drop R2 copy only when >= N healthy peer replicas **and** older than X days

AC
- Upload to playable-from-another-account works end to end.
- Uploader goes offline: track still plays (served by seeder/R2).
- A reported track can be blocked and disappears from all clients within one refresh.

### Phase 6: Availability UX and requests (2-3 days) *(superseded by the database-free design, `docs/decisions.md` 0016)*
Tasks
- [x] Per-track availability badge: `Available (n peers)`, `Backed up`, `Owner offline, request`
- [x] Request/wishlist: `requests` table, notify holders on next login, auto-fetch when available
- [x] Hide the peer count when the network is tiny (avoid showing "0 peers" prominently)

AC
- Badge reflects real presence within 90 s; requesting an unavailable track results in a notification once a holder is online.

### Phase 7: Replica controller (4-5 days) *(superseded by the database-free design, `docs/decisions.md` 0016)*
Tasks
- [x] Supabase Edge Function or scheduled worker: read presence, compute seeders per track, write `seeder_snapshots` *(runs inside the seeder, `docs/decisions.md` 0006)*
- [x] Policy: target replicas per track (popularity-weighted, e.g. 3 to 10); for under-replicated tracks, send "please fetch X" to online users with free **donated** space
- [x] Prefer donors whose online hours differ from the owner's
- [x] Mailbox eviction rule uses real `seeding` replica counts
- [x] Locality-aware peer preference (same LAN / low RTT) where WebRTC stats allow *(web: swarm downloads let relayed and far peers go once close ones feed playback; the Nostr transport asks the best-connected peer first; Stats shows bytes by path; `docs/decisions.md` 0044-0045, results in `docs/sim-results-locality.md`)*

AC
- In the simulator, killing the original uploader keeps availability >= 99% for tracks with target replicas met.

### Phase 8: Simulator, metrics, hardening (5-7 days)
Tasks
- [x] `packages/sim`: Playwright launches N browser contexts (5 to 30) running scripted listeners; simulate churn, throttled uplinks, and a NAT-restricted subset *(deterministic model for churn/uplinks/NAT; Playwright runner for real browsers with CDP throttling)*
- [x] Scenarios: cold start (1 user), growing swarm, uploader leaves, popular song burst, cache-pressure
- [x] Metrics dashboard (simple page reading `play_events` + `seeder_snapshots`): peer-offload %, TTFA p50/p95, cache hit rate, rebuffer count, availability %
- [x] TURN fallback for failed direct connections (coturn on Oracle VM) with a strict bandwidth cap *(config + short-lived credential endpoint written; not deployed)*
- [x] PWA: `app/manifest.ts`, service worker in `public/`, install prompt, offline shell (check scope does not conflict with the WebTorrent worker) *(manifest + one root-scope worker shared with WebTorrent; no custom install-prompt UI, the browser's own is used)*
- [x] Security pass: CSP headers (via `next.config`), rate limiting on Route Handlers, input validation, dependency audit
- [ ] README, architecture diagram, demo video, results table *(README, diagram and results table done; demo video not recorded)*

AC
- Published numbers, e.g. "X% of bytes served by peers in a 20-node simulation; TTFA p95 under N ms".
- Lighthouse PWA checks pass; deployed on Vercel.

### Phase 9: Stretch (pick what is interesting)
- Head/body split so the first ~10 s of popular tracks is cached widely
- [x] Predictive prefetch (Markov chain over next-track transitions), Wi-Fi only *(web; `docs/decisions.md` 0040, results in `docs/sim-results-prefetch.md`; Android needs a media cache first)*
- [x] Even out volume (publisher-measured, signed BS.1770 loudness) and optional crossfade *(`docs/decisions.md` 0041; the Android app has the same switch, 0046; crossfade has an E2E test)*
- [x] Gapless playback: the next song is loaded on a second element in the last 15 s (5 s when saving data) and starts within milliseconds *(web; `docs/decisions.md` 0043, 0046)*
- Erasure-coded shards (Reed-Solomon WASM; systematic code so playback does not need decoding)
- libp2p transport and custom protocol
- Contribution score and tit-for-tat priority
- Android app (Capacitor or React Native) with a foreground-service seeder
- [x] Several web sources per song: signed mirrors, per-device host health with hedged probes (web and Android), publisher link-health check, "Mirror on site", format check before publishing *(`docs/decisions.md` 0037-0039; results in `docs/sim-results-sources.md`)*

---

## 9. Testing strategy

| Level | Tool | What |
|---|---|---|
| Unit | Vitest | cache scoring, eviction, presence state machine, fetch-order decisions |
| Property | fast-check | cache never exceeds cap; pinned never evicted |
| Integration | Vitest + local seeder | TrackFetcher against a real swarm in CI |
| E2E | Playwright | play, seek, queue, offline pinned playback, upload |
| Swarm sim | `packages/sim` | churn, availability, offload, TTFA |
| Security | manual + checks | RLS bypass attempts, upload abuse, XSS in metadata |

---

## 10. Free-tier budget watch

| Service | Free allowance (verify current) | Watch for |
|---|---|---|
| Vercel Hobby | free for non-commercial use; function/bandwidth limits | Route Handler invocations, bandwidth; the app itself serves no audio, so usage should stay low |
| Cloudflare R2 | ~10 GB storage, no egress fee | storage fills with mailbox; evict |
| Supabase | small DB, limited Realtime connections, project may pause when inactive | concurrent Realtime connections; keep-alive ping |
| Oracle Always Free VM | small ARM/AMD VM with bandwidth allowance | single point of failure; back up seeder library list |
| Public trackers / STUN | free | trackers can be unreliable; plan own tracker later |

Keep the catalog small at first (50 to 200 tracks).

---

## 11. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Copyright abuse via user uploads | License attestation, hash ban list, report flow, moderation queue, CC-only seed library |
| Songs unavailable when owners are offline | Mailbox + seeder backup, replica controller, request queue, honest availability UI |
| IP exposure over WebRTC | Clear privacy notice; swarm limited to catalog hashes; seeding opt-out |
| Safari / iOS limits | Seeding only while open; Opus support checked in Phase 0; accept degraded mode |
| TURN cost | Fallback only, bandwidth-capped, self-hosted |
| Malicious files | Type/size validation, decode check server-side on seeder, never execute or inline-render user content |
| Free-tier exhaustion | Metrics + alerts, small catalog, eviction of mailbox |
| Scope creep | Phase gates; stretch work only after Phase 8 |

---

## 12. Definition of done (web MVP = end of Phase 8)

- [x] Works with 1 user (seeder + web seed) and with 20 simulated users
- [x] Cache usage never exceeds the user's cap (property-tested)
- [ ] Uploaded song stays playable after the uploader disconnects *(n/a: there are no uploads in the database-free design)*
- [x] Reported/blocked hashes are rejected by every client
- [x] Metrics page and published simulation results
- [ ] Deployed on free tiers, README with architecture and demo *(README with architecture is done; deployment and demo video intentionally not done)*
