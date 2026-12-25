# Rust port

**Goal.** Port the framework-free logic (`packages/core`), the simulator (`packages/sim`) and the publisher and seeder tools (`apps/seeder`) to Rust, with the same behaviour and the same files on disk.

**Why.** These three are the systems part of the project: signing, caching with hard invariants, fetching with timeouts and cancellation, a deterministic simulator and a long-running server. They have no UI, and their tests can check the port.

## Approaches considered

| Option                                                          | Trade-off                                                                                                                                   |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Core, simulator and seeder (chosen)**                      | Can be checked against the TypeScript tests. The web and Android apps keep using `packages/core`, so the shared logic exists twice for now. |
| 2. Option 1, then the web app runs the Rust core as WebAssembly | One copy of the logic on the web, but 74 web files import core and every call would cross a JS/WASM boundary. Possible later.               |
| 3. Everything, both apps included                               | A full rewrite. The apps lean on WebTorrent, React Native and browser APIs that have no mature Rust replacement.                            |

## Rules

- The TypeScript stays until the Rust version has replaced it in real use. Nothing in `apps/` or `packages/` changes. A change to shared logic must be made in both places until then.
- Same formats: `seed.json`, `channel.key.json`, `default.json`, `.torrent` files and environment variables. Each side must accept what the other writes.
- One module and its tests per commit. `cargo fmt --check`, `cargo clippy -- -D warnings` and `cargo test` pass before each commit.
- The hard rules of `CLAUDE.md` hold: signed manifests only, license and source on every entry, the cache cap is property-tested, no secrets in git or in logs.
- Every new dependency gets a one-line reason in its `Cargo.toml`.

## Layout

```
crates/core      packages/core   same module names, snake_case files
crates/sim       packages/sim    model simulator (the browser mode stays in TypeScript: it drives Playwright)
crates/seeder    apps/seeder     one `swarmplay` binary with a subcommand per pnpm script
```

## Design choices

- **`CacheManager` takes `&mut self`.** The TypeScript class queues its operations so that two of them cannot interleave between "check" and "write". Exclusive borrowing gives the same guarantee at compile time; callers that share a cache put it behind a mutex.
- **Cancellation** uses `CancellationToken` where the TypeScript uses `AbortSignal`.
- **Signatures cover exact bytes**, so canonical JSON must match JavaScript's: keys in UTF-16 order and numbers printed the way ECMAScript prints them (`js.rs`, `manifest.rs`).
- **Math** in the simulator uses `libm`, the same fdlibm family V8 uses, so the generated tables can be compared with `docs/sim-results-*.md`.
- **The live seeder only answers.** WebTorrent's Node client also sends its own connection offers. A listener sends offers with every announce, so the seeder waits for those and hundreds of songs do not mean hundreds of half-open connections. The cost: in a swarm with more than about 5 peers a tracker may pass a listener's offers to other listeners first.
- **`webrtc` 0.17** for data channels: the last line of its Tokio API, while 0.20 and later are alphas. `str0m` was the other candidate; it leaves sockets, STUN and timers to the caller.

## Commands

Build once with `cargo build --release`; the program is `target/release/swarmplay`. Or use `cargo run --release --bin swarmplay -- <command>`. It reads the same environment variables and files as the `pnpm` scripts, with one exception noted below.

| `swarmplay …`                                               | Replaces                                             |
| ----------------------------------------------------------- | ---------------------------------------------------- |
| `seed`                                                      | `pnpm seeder`                                        |
| `tracker`, `relay`                                          | `pnpm tracker`, `pnpm relay`                         |
| `catalog keygen`, `build`, `sign`, `publish`, `validate`    | `pnpm catalog:…`                                     |
| `catalog push-butterdb`, `ls-butterdb`                      | `pnpm catalog:push-butterdb`, `:ls-butterdb`         |
| `catalog sync-gateway`, `watch`                             | `pnpm catalog:sync-gateway`, `:watch`                |
| `dashboard`, `studio`, `studio-login`                       | `pnpm dashboard`, `pnpm studio`, `pnpm studio:login` |
| `swarmplay-sim` (`cargo run --release --bin swarmplay-sim`) | `pnpm sim` without `--mode browser`                  |

## What is different on purpose

- `BUTTERDBD_CONFIG` names ButterDB's own `butterdb.toml`. In the TypeScript tools `BUTTERDB_CONFIG` means both that file and our `butterdb.json`, so setting it breaks one of them.
- `.torrent` files have the creation date 0, as `build-catalog.ts` intended (its library reads 0 as "not set"). The rest is byte for byte the same, and so is the infohash.
- The seeder leaves out blocked songs and files that no longer match the catalog, and reports the second kind.
- The gateway sync gives two songs with the same artist and title separate files. The second one used to overwrite the first.
- Reading a license from a source page sends the request to the address that was checked, which closes a DNS rebinding gap.
- Dashboard requests that change the catalog wait for each other.
- The tracker does not answer classic HTTP announces, and the seeder speaks only WebRTC, no TCP. Browsers use neither.

## How it was checked

- Unit, property and integration tests: `cargo test`. The live seeder is tested with a WebRTC listener over a real tracker.
- Signed manifests, room ids and `.torrent` files are compared with fixtures that the TypeScript code made. Simulator tables are identical for seven configurations.
- The web app's Playwright suite, with the Rust catalog tools, tracker, relay and seeder in place of the Node ones: 31 or 32 of 32 pass. The one that comes and goes wants the first sound within 3 s late in the run. In the same container it fails as often with the Node tools (3 of 3 runs, 3.4 to 3.7 s) as with the Rust ones (2 of 3 runs, 2.5 to 4.6 s). On its own it passes with both, in about 1 s.
- A Chromium page with the web seed blocked got every byte from the Rust seeder.
- WebTorrent's Node client: 1, 5 and 24 listeners at once, and a magnet link.

Not checked: a run on the public internet (public trackers, STUN, a real NAT), and `studio`, `studio-login`, ButterDB and ButterGateway on a Mac. These were only tested against stand-ins. Try them before you retire the Node versions.

## Order of work

- [x] Core: types, formats, hashing, licenses, manifest, settings
- [x] Core: eviction, `CacheManager`
- [x] Core: source ranking, hedged race, HTTP transport, `TrackFetcher`
- [x] Core: loudness, player decisions, queue
- [x] Core: recommendations, next-song prediction
- [x] Core: tags and covers, search, duplicates
- [x] Core: presence, replicas, metrics, peer locality, lobby and public swarm
- [x] Core: tracker scrape, S3 and ButterGateway clients
- [x] Simulator: every model scenario, tables compared with the TypeScript output
- [x] Seeder: catalog tools, tracker, relay, dashboard, gateway sync, studio
- [x] Seeder: live WebRTC seeding to real WebTorrent clients
