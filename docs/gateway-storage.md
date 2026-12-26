# Song storage through ButterGateway (add-on)

Status: **proposed**, not built. Approve this plan before work starts (CLAUDE.md working agreement 2: new storage
backend). When approved, the decision is recorded as `docs/decisions.md` 0035.

## 1. The idea

Today the shared song store is a `butterdbd` server on the publisher's Mac, reached through a Tailscale Funnel
(`docs/cloud-storage-butterdb.md`). That works, but it needs the Mac, ButterDB and the tunnel to stay on, and the
tunnel name resolves to a private address on the host Mac, which browsers block.

**ButterGateway** (`~/projects/ButterGateway`) is a small HTTP server in front of a ButterDB project. It talks to
Telegram directly, serves files with byte ranges, and can run on Render or any Docker host. Swarmplay would store songs
in a **public-read bucket** of that project and point each song's web seed at the gateway's address.

Nothing changes for listeners or for the signed catalog format: a song is still a `webSeedUrl` plus its SHA-256, and
every download is verified before it is played or cached (CLAUDE.md rule 5).

## 2. What changes

| Who       | Before                                                                 | After                                                                                                                 |
| --------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Listener  | Plays from your Mac's tunnel while it is up                            | Plays from the gateway's public https address; no Mac needed once it is hosted                                        |
| Publisher | `pnpm catalog:push-butterdb` signs S3 requests (SigV4) for `butterdbd` | The same command (and the dashboard) can target the gateway, which signs requests its own way (`BUTTER1-HMAC-SHA256`) |

## 3. How it works

```
 Publisher's machine                       Hosted gateway                  Telegram
 pnpm catalog:push (or dashboard) ──►  PUT /v1/buckets/songs/objects/<sha>.<ext>  ──►  your project
 (key in ~/.swarmplay/gateway.json)         │
                                            │ public GET with Range (no key)
                                            ▼
 Signed catalog lists webSeedUrl ──► Web app / Android / iPhone (check SHA-256, then play)
```

- Object names stay content-addressed: `<sha256>.<ext>` and `<sha256>.<ext>.torrent`, so re-runs skip what is stored.
- A song's links become `https://<gateway>/v1/buckets/songs/objects/<sha256>.<ext>`.
- Only the publisher can write; reads of a `public-read` bucket need no key.

## 4. Security

- **A narrow key.** Create a key with `./butter-gateway keygen --scope read,write --buckets songs`, not the `admin:*`
  key from `init`. It lives in `~/.swarmplay/gateway.json` (outside the repo, mode 0600), never in git, the website or
  the apps (CLAUDE.md rules 2 and 3).
- **The Telegram session stays on the host.** It is in the gateway's own `.env` (and Render's environment settings),
  never in Swarmplay.
- **Bearer mode off in production.** `BUTTER_ALLOW_BEARER` is for local curl tests only; the publisher tool uses signed
  requests.
- **CORS** allows only `https://swarmplay.vercel.app` and `http://localhost:3100`
  (`BUTTER_CORS_ORIGINS`). Phones do not need it.
- **https only** for song links: the phone apps refuse plain http.
- **Legal content only** is unchanged (CLAUDE.md rule 1): every song still needs a license and a source (or the
  `self:own-work` confirmation) before it is uploaded.

## 5. Requirements and limits

| Item            | Detail                                                                                                                                                                           |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hosting         | Render (or any Docker host) for always-on; a Cloudflare quick tunnel works for testing only. Render free sleeps after 15 minutes idle, so the first play after a pause is slower |
| Upload size     | One `PUT` is at most 64 MiB (the gateway default). Current songs are 55-58 MB; larger files need the upload-session API (9.15 of its README)                                     |
| Upload rate     | 6 files per minute per instance by default. A song is two files (audio and torrent), so about 3 songs per minute; the tool waits on `Retry-After`                                |
| Download slices | Ranges are served in slices of at most 16 MiB; browsers and the player already handle partial responses                                                                          |
| Telegram risk   | One personal account serves every listener, as with `butterdbd`. Start small                                                                                                     |
| Existing files  | The `songs` bucket already holds one file with a title-style name. It is left alone; songs are re-uploaded under hash names                                                      |
| Gateway status  | Version 0.1.0. Keep the original song files; the store is not the only copy                                                                                                      |

## 6. Build plan

Each step ships with tests and its own commit; `pnpm lint && pnpm typecheck && pnpm test` pass before each commit.

| #   | Step                                                                                                        | Where                           | Verified by                                                                             |
| --- | ----------------------------------------------------------------------------------------------------------- | ------------------------------- | --------------------------------------------------------------------------------------- |
| 1   | `BUTTER1-HMAC-SHA256` request signing on Web Crypto                                                         | `packages/core/src/gateway/`    | Unit tests against the README's canonical string and a request the real gateway accepts |
| 2   | Small gateway client over `fetch`: HEAD, PUT, list, delete, typed errors, `Retry-After`, timeouts           | `packages/core/src/gateway/`    | Unit tests with a fake `fetch`                                                          |
| 3   | A `StorageBackend` interface (head, put, list, delete, public base) with the S3 and gateway implementations | `apps/seeder/src/`              | The existing push tests pass unchanged for S3; new ones for the gateway                 |
| 4   | `~/.swarmplay/gateway.json` loader and `pnpm catalog:push` (keeps `catalog:push-butterdb` as an alias)      | `apps/seeder`                   | Integration test against a fake gateway                                                 |
| 5   | Dashboard and `catalog:ls` use the chosen backend (health shows which one)                                  | `apps/seeder/src/dashboard/`    | Dashboard tests with the fake gateway                                                   |
| 6   | Setup guide: key, CORS, public address, Render deploy, turning bearer off                                   | `docs/guide/gateway-storage.md` | Followed end to end                                                                     |
| 7   | End-to-end: upload one licensed song, play it on the live site from Safari and Chrome, with the Mac off     | live site                       | Manual run, results recorded                                                            |

### New dependencies

None planned. The signing uses Web Crypto (HMAC-SHA256, SHA-256), available in Node.

## 7. Out of scope

- Per-user uploads or accounts (see `docs/cloud-storage-butterdb.md` §8).
- Removing the `butterdbd` path; both backends stay available.
- The gateway's own code (`~/projects/ButterGateway`); this plan only adds a client for it.

## 8. Open questions for the owner

1. Approve the plan as written?
2. Host on **Render** (always-on) or start with a Cloudflare quick tunnel for testing?
3. Keep the existing `songs` bucket, or create a separate bucket (for example `swarmplay-music`) for the catalog?
4. Which songs go in first? The two currently in the catalog are the ones flagged earlier as likely commercial releases
   labelled "own work"; they should be replaced with songs you may legally share.
