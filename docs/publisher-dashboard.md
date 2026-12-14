# Publisher dashboard (local, ButterDB)

Status: **built** (steps 1-6 and the docs; try step 7, the manual run with your real songs, yourself).
Decision recorded as `docs/decisions.md` 0034.

## 1. The idea

A visual page, in the spirit of the ButterDB admin app, to manage the shared song store: browse what is stored, add
songs, check health, and take songs down. It runs **only on the publisher's Mac** (`pnpm dashboard`, bound to
`127.0.0.1`). The deployed web app is unchanged and stays server-free.

Why local, not in the web app: the ButterDB secret key and the channel signing key must never reach a browser, git or
a hosted site (CLAUDE.md rules 2 and 3). A local server that reads `~/.swarmplay/butterdb.json` and
`catalog/channel.key.json` on the server side keeps both keys where they already live.

The ButterDB admin app cannot do this job: it only opens projects it created itself and has no S3 server or access
keys (see `docs/cloud-storage-butterdb.md`).

## 2. Screens

| Screen   | Shows / does                                                                                                                                                                                                                                                                                                     |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Songs    | Every song in the bucket joined with `catalog/seed.json`: title, artist, size, license, hash, measured loudness (or "not measured": players cannot even out that song's volume), and a state (`published`, `uploaded, not in catalog`, `in catalog, not uploaded`). Play button streams from the public address. |
| Add song | Choose a file, fill title, artist, license, license link, source link (all required). Uploads to ButterDB, updates `seed.json`, re-signs the catalog. Same checks as `catalog:push-butterdb`.                                                                                                                    |
| Health   | ButterDB reachable (local and public), tunnel up, CORS check, storage used, count of songs, last catalog `seq` and signing time.                                                                                                                                                                                 |
| Takedown | Block a song (adds its `sha256` to `catalog/blocked.json`, re-signs), with an optional "also delete from bucket" step that asks for confirmation.                                                                                                                                                                |

## 3. How it works

```
Browser (127.0.0.1:3200) ──► apps/seeder dashboard server (Node, loopback only)
                                 ├─ ~/.swarmplay/butterdb.json   → S3 client (packages/core/src/s3)
                                 ├─ catalog/seed.json, blocked.json
                                 └─ catalog/channel.key.json     → sign (packages/core manifest)
```

- Reuses what exists: `S3Client`, `pushTrack`, `listObjects`, the signer in `apps/seeder/src/channel.ts`.
  `channel.ts` and `push-butterdb.ts` gain exported functions so the dashboard and the commands share one code path.
- Plain server-rendered HTML plus a little client script; no framework and no new dependency (CLAUDE.md rule 6).

## 4. Security

- Binds to `127.0.0.1` only; refuses any other `Host` header (DNS-rebinding guard, like ButterDB's own).
- Every mutating request needs a random per-run token printed in the terminal and held in a cookie; no CORS.
- Keys are read server-side and never sent to the page or logged.
- Upload keeps the rules: license and source required (rule 1), SHA-256 content-addressed names, blocked hashes
  refused, infohash unchanged.
- Delete from bucket is opt-in, confirmed, and never touches catalog history; the blocklist is the primary takedown.

## 5. Build plan

Each step ships with tests and its own commit; `pnpm lint && pnpm typecheck && pnpm test` pass before each commit.

| #   | Step                                                                              | Verified by                                                              |
| --- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 1   | Refactor: export sign and push functions from `channel.ts` and `push-butterdb.ts` | Existing tests still pass                                                |
| 2   | Dashboard server skeleton: loopback bind, Host check, token, health endpoint      | Unit tests: wrong Host and missing token rejected                        |
| 3   | Songs screen and joined listing (bucket + seed + catalog)                         | Test against fake bucket                                                 |
| 4   | Add song: upload, license validation, re-sign                                     | Integration test with fake bucket; tampered or unlicensed input rejected |
| 5   | Health screen                                                                     | Tests with fake fetch                                                    |
| 6   | Takedown: block + optional delete                                                 | Test that blocked hash is in re-signed manifest                          |
| 7   | Docs: `docs/guide/cloud-storage.md` section, decision 0034                        | Manual run with your bucket                                              |

## 6. Limits

- Works only while the Mac, ButterDB and the tunnel are on; the dashboard itself is not available remotely.
- One publisher, one channel. No user accounts or multi-user editing.

## 7. Out of scope

- Per-user uploads or accounts (see `docs/cloud-storage-butterdb.md` §8).
- Hosting the dashboard publicly.
- Replacing the existing `/publish` page; it keeps working for browser-based signing.
