# CLAUDE.md

Guidance for Claude Code when working in this repository. Read this file first, then `plan.md`.

## Project

**Swarmplay** (working name): a web music player where audio is served by a swarm of users' browsers (WebTorrent / WebRTC), with **no server database and no accounts**: the catalog is a signed manifest each device verifies and stores itself, and an optional always-on seeder + HTTP web seed is the baseline. It must work with 0 or 1 peers and get cheaper as peers join.

The source of truth for scope, data model, and phases is **`plan.md`**. If code and `plan.md` disagree, stop and ask, or update `plan.md` deliberately with a note in `docs/decisions.md`. (Phases 4-7 of `plan.md` are superseded by the database-free design: `docs/decisions.md` 0016.)

## About the developer

The developer is a CS student using this project to learn distributed systems and build a portfolio for internships. So:
- Explain non-obvious design choices briefly (a short comment or a note in `docs/decisions.md`).
- Prefer clear, readable code over clever code.
- When there is a trade-off, state both options and the reason for the choice.

## Hard rules (never violate)

1. **Legal content only.** Never add copyrighted commercial tracks, torrents/magnets of them, or scrapers for them. Seed library = CC / public domain / explicitly artist-licensed, each with `license`, `license_url`, `source_url` recorded in `catalog/seed.json`.
2. **No secrets in git.** Use `.env.local` (git-ignored) and `.env.example` with placeholder values. The channel's private signing key (`catalog/channel.key.json`) is git-ignored. Never log keys.
3. **No secret ever reaches the browser.** There are no accounts or database; the only server secret is the optional TURN shared secret. Never put a secret in a `NEXT_PUBLIC_` variable.
3a. **Browser-only code stays client-side.** WebTorrent, OPFS, IndexedDB, and the audio element are used only in `'use client'` components or hooks (loaded with dynamic import / `ssr: false`). Never import them from server components, Route Handlers, or server utilities.
4. **Every cache write goes through `CacheManager`.** Nothing writes audio to OPFS/IndexedDB directly. The invariant `usage <= cap` is tested by property tests.
5. **Never trust catalog or network data without verifying it.** Manifests are accepted only if signed by the pinned channel key (the one exception is the separate, clearly labelled Nearby lobby, which is trust-on-first-use: see `docs/decisions.md` 0019); entries without a license and source are dropped; downloaded audio is checked against the catalog's `sha256`; blocked hashes are never fetched, cached or seeded.
6. **No new dependency without a one-line justification** in the PR/commit message. Prefer the platform (Web APIs) over libraries.
7. **Do not skip phase gates.** Work in the order in `plan.md`; a phase is done only when its acceptance criteria pass.

## Tech stack

- Language: TypeScript (strict mode) everywhere
- Web: Next.js (App Router) + React + Tailwind, Zustand for player state
- P2P: WebTorrent (browser build, WebRTC), web seed via HTTP (`urlList`)
- Storage: OPFS for audio, IndexedDB for the local index and settings
- Catalog: Ed25519-signed manifests (WebCrypto), stored per device in IndexedDB; availability from tracker scrapes
- Hosting: any static-friendly host (the app plus your signed `default.json`, audio and `.torrent` files)
- Seeder: Node.js headless WebTorrent client on an always-on host
- Tests: Vitest, fast-check (property tests), Playwright (E2E + swarm simulator)
- Package manager: pnpm workspaces

Check current docs for Next.js (App Router) and WebTorrent (v3 ESM + service-worker streaming) before writing integration code; APIs change.

## Repository layout

```
apps/
  web/            # Next.js (App Router) PWA; also hosts Route Handlers for uploads/admin
  mobile/         # Android app (React Native CLI): same channel and core logic, HTTP-first (no P2P yet)
  seeder/         # headless seeder + backup puller (Node)
packages/
  core/           # framework-free logic: TrackFetcher, CacheManager, presence state machine,
                  #   scoring, settings schema. No React imports here.
  sim/            # Playwright-based swarm simulator + scenarios
crates/           # Rust port of core, sim and seeder (docs/rust-port.md); the TypeScript stays the default
  core/  sim/  seeder/
catalog/
  seed.json       # your tracks (license + source per track); channel.json, blocked.json
docs/
  decisions.md    # short ADR-style log of decisions and why
plan.md
CLAUDE.md
```

Also present: `tools/` (catalog validator), `deploy/` (systemd unit, capped coturn config; files only), `docs/sim-results-*.md` (generated simulator output).

Keep **business logic in `packages/core`** so the web app, seeder, and simulator share it and it is unit-testable without a browser. `crates/core` is its Rust port: change both together.

## Commands

```bash
pnpm install                # install all workspaces
pnpm dev                    # run the web app (apps/web) on http://localhost:3100
pnpm tracker                # local WebSocket tracker on :8000 (dev only)
pnpm relay                  # tiny local Nostr relay on :8001 (tests; set NEXT_PUBLIC_NOSTR_RELAYS=ws://localhost:8001)
pnpm seeder                 # run the local seeder (apps/seeder)
pnpm test                   # unit + property tests (Vitest)
pnpm test:e2e               # Playwright E2E
pnpm sim -- --scenario cold-start --nodes 10   # swarm simulator
pnpm lint && pnpm typecheck # must pass before every commit
pnpm build                  # production build
# Adding songs can also be done in the app at /publish (no terminal).
pnpm catalog:keygen         # once: the channel's Ed25519 signing key (private, git-ignored)
pnpm catalog:publish        # hash files, build .torrent files, sign the catalog
pnpm catalog:sign           # re-sign only (e.g. after editing blocked.json)
pnpm catalog:build          # hash files + build .torrent files only
pnpm catalog:validate       # check every track has license + source + valid loudness (also runs in CI); node tools/validate-seed.mjs <file> checks a draft
pnpm catalog:push-butterdb  # upload songs + .torrent files to the shared ButterDB bucket, repoint the catalog, re-sign (docs/guide/cloud-storage.md)
pnpm catalog:ls-butterdb    # list what is stored in the ButterDB bucket (read-only)
pnpm dashboard              # local publisher dashboard on 127.0.0.1:3200 (songs, add, health, takedown)
pnpm studio                 # one command: start/reuse ButterDB, check the Tailscale Funnel, open the dashboard
pnpm studio:login install   # start ButterDB at every login (launchd agent); also: uninstall, status
pnpm --filter @swarmplay/mobile android   # Android app (React Native): build + install debug (needs Java 17 + Android SDK)
pnpm --filter @swarmplay/mobile test      # Android app unit tests (Jest)
cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test   # the Rust port: must pass before a commit in crates/
cargo run --release --bin swarmplay -- --help   # the Rust publisher tools and seeder (docs/rust-port.md)
pnpm mobile:release -- --base-url https://… # signed release APKs + android-latest.json (needs the release key, docs/release.md)
```

`pnpm test` also runs the web unit tests, the Android app's Jest tests and the real-swarm integration tests in `apps/seeder`. The repo pins pnpm 10 (`packageManager`); an older global pnpm wants to reinstall everything, so use `npx pnpm@10.34.9` (or corepack) for installs. The E2E run synthesizes its own throwaway test tones (`apps/web/e2e/fixtures.mjs`). `pnpm sim -- --all --nodes 20` runs every scenario; add `--mode browser` to drive real Chromium (needs the stack running).

If a command does not exist yet, create it as part of the relevant phase and document it here.

## Conventions

### Code
- `strict` TypeScript, no `any` (use `unknown` + narrowing); no non-null `!` without a comment.
- Pure functions for logic (scoring, eviction choice, state transitions) with side effects at the edges, so they are easy to test.
- Async operations get timeouts and cancellation (`AbortController`); P2P code must assume peers vanish at any time.
- Errors: typed result objects or explicit error classes in `core`; never swallow errors silently. User-facing errors are short and actionable.
- Names: `camelCase` functions/vars, `PascalCase` types/components, `kebab-case` files.
- Small modules: one responsibility per file; avoid files over ~300 lines.

### Next.js conventions
- Pages are thin server components; the catalog, player, P2P and storage code is client-side (the catalog lives on the device).
- The audio element and `PlayerProvider` live in the **root layout** so playback survives navigation. Do not move them into a page.
- Catalog, search and track views read the on-device catalog store (`lib/catalog`); play buttons call the player store.
- The only server code is the optional `/api/turn` route; it must validate input and keep its secret server-side.
- The service worker file lives in `public/` (root scope). Check for scope conflicts before adding any PWA plugin.
- Keep `packages/core` free of Next and React imports so the seeder and simulator can reuse it.

### Domain terms (use consistently)
- **infohash**: swarm identity of a track. **sha256**: file content hash for dedupe and bans.
- **replica**: a device in state `seeding` or `playing` with a fresh heartbeat, **not** merely an installed app.
- **pools**: `pinned` (never auto-evicted), `hot` (recent), `donated` (network-assigned).
- **channel**: a publisher's signed manifest (tracks + blocklist) that devices subscribe to by address + pinned public key.
- **fetch order**: cache, then peers, then web seed.

### Presence and counting
- A **play** counts only after ~30 s of real audio output.
- Availability numbers are peers announced to the tracker; never present them as more than that.

### Git
- Small commits, imperative messages (`Add CacheManager eviction scoring`).
- One branch per phase task group (`phase-3-cache`); keep `main` green.
- Update the checkboxes in `plan.md` as tasks complete.

## Testing expectations

- Every `packages/core` module ships with unit tests in the same change.
- Cache invariants (usage never exceeds cap; pinned never evicted; playing/next track protected) must be **property-tested** with fast-check.
- Any change to manifest verification needs a test proving a tampered, wrongly-keyed or unlicensed manifest/entry is rejected.
- For P2P behavior, prefer a deterministic integration test (local seeder + 2 clients) over mocking WebTorrent.
- Do not mark a phase complete without running its acceptance criteria.

## Working agreement

1. Before starting a task: read the relevant `plan.md` phase, restate the plan in 3-5 bullets, then implement.
2. For anything that changes architecture, data model, or adds a dependency: propose first, then proceed after confirmation.
3. After a task: run `pnpm lint && pnpm typecheck && pnpm test`, then summarize what changed, what was verified, and what is next.
4. If something is unclear or blocked (free-tier limits, browser support, API changes), say so and offer options rather than guessing.
5. Do not over-engineer: build the simplest version that meets the acceptance criteria; stretch features (erasure coding, libp2p, predictive prefetch) wait until Phase 9.
6. When adding metrics or logs, never include personal data beyond the anonymous user id; no raw IP addresses.

## Known constraints to keep in mind

- Browser tabs are throttled in the background; web seeding is **best effort** and only while the app is open. iOS Safari is the most restrictive.
- WebRTC exposes IP addresses to peers; keep the privacy notice accurate.
- Roughly 15-20% of peers may need a TURN relay; TURN is a capped fallback, not the main path.
- Free hosting has limits (bandwidth, storage). Keep the catalog small.
- Safari audio format support must be verified (Phase 0, Spike B) before locking the canonical format.

## Definition of done (per task)

- Acceptance criteria in `plan.md` pass
- Lint, typecheck, and tests pass
- No secrets, no copyrighted content added
- `plan.md` checkboxes and `docs/decisions.md` updated when relevant
