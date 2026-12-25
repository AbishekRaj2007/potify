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

- The TypeScript stays until the Rust version has replaced it in real use. Nothing in `apps/` or `packages/` changes.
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

## Order of work

- [ ] Core: types, formats, hashing, licenses, manifest, settings
- [ ] Core: eviction, `CacheManager`
- [ ] Core: source ranking, hedged race, HTTP transport, `TrackFetcher`
- [ ] Core: loudness, player decisions, queue
- [ ] Core: recommendations, next-song prediction
- [ ] Core: tags and covers, search, duplicates
- [ ] Core: presence, replicas, metrics, peer locality, lobby and public swarm
- [ ] Core: tracker scrape, S3 and ButterGateway clients
- [ ] Simulator: every model scenario, tables compared with the TypeScript output
- [ ] Seeder: catalog tools, tracker, relay, dashboard, gateway sync, studio
- [ ] Seeder: live WebRTC seeding to real WebTorrent clients (highest risk, done last; the Node seeder stays if this is not reliable)
