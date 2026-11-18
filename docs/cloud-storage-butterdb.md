# Cloud storage with ButterDB (add-on feature)

Status: **approved and built** (steps 1-4; step 5, the live end-to-end check, needs the owner's ButterDB running).
Decision recorded as `docs/decisions.md` 0033.

## 1. The idea

Swarmplay's **shared music** (the songs in the channel, published with a license) is stored in **one common ButterDB**,
running on the owner's machine and keeping its bytes in the **owner's Telegram account**. Every user of the web app,
Android and iPhone plays those songs from it.

- **One shared store**, not one per user. Users do not need ButterDB, Telegram or any setup.
- **Free:** Telegram is the storage.
- **No server code, no accounts, no database** added to Swarmplay: it plugs into the signed catalog both apps already
  read.
- **Only the publisher uploads.** The ButterDB key never leaves the publisher's machine, so every stored song still
  passes the license and source check (CLAUDE.md rule 1).

Not in this plan: users uploading their own private music into the common account. That needs a server, accounts and
upload moderation (see §8).

## 2. What changes for people

| Who                | Before                                             | After                                                                                                    |
| ------------------ | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Listener (any app) | A channel song plays only if someone nearby has it | Channel songs always play, streamed from the common store; peers and offline copies are still used first |
| Publisher (owner)  | Song files hosted on the website                   | One command uploads the songs to the common store and re-signs the catalog                               |

## 3. How it works

```
 Publisher's machine                         Your Telegram account
 ───────────────────                         ─────────────────────
 pnpm catalog:push-butterdb  ── S3 PUT ──►  ButterDB ──► private channel "swarmplay-music"
   (key in ~/.swarmplay/butterdb.json)        │
                                              │ public read (GET, HEAD, ranges)
                                              ▼
 Signed catalog (default.json) lists ──► Web app / Android / iPhone
 each song's link to the common store       (check SHA-256, then play)
```

1. The publisher adds licensed songs as today (`/publish` or `pnpm catalog:publish`).
2. `pnpm catalog:push-butterdb` uploads every song file (`<sha256>.<ext>`) and its `.torrent` into the bucket
   `swarmplay-music`, skipping files already there.
3. The catalog's song links point at `https://<public-address>/swarmplay-music/<sha256>.<ext>`, and the catalog is
   re-signed with the channel key.
4. Apps read the catalog as today. Fetch order stays: this device, then peers, then the common store.
5. Every downloaded song is checked against its SHA-256 before it plays from cache or is kept (CLAUDE.md rule 5), so a
   damaged or swapped file in storage can never be played as the real song.

## 4. Security

- **Only the publisher can write.** The ButterDB access key lives in `~/.swarmplay/butterdb.json` on the publisher's
  machine (outside the repo, mode `0600`), never in git, the website or the apps (CLAUDE.md rules 2 and 3).
- **Use a key scoped to the one bucket.** A leaked key then cannot reach anything else in the Telegram account.
- **Public read only for this bucket.** Listeners download with plain GET; the bucket policy allows `GET` and `HEAD`
  only. Nothing private goes in it.
- **CORS** allows only `https://swarmplay.vercel.app` and `http://localhost:3100` (the web app needs it; phones do not).
- **https only:** the phone app already refuses non-https song links.

## 5. Requirements and limits

| Item                  | Detail                                                                                                                                                                                                                                        |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Always-on machine     | ButterDB runs on the owner's Mac. When it is off, songs fall back to peers and offline copies, as today.                                                                                                                                      |
| Public https address  | Free: **Tailscale Funnel** (`https://<machine>.<tailnet>.ts.net`, no domain) or Cloudflare Tunnel (needs a domain).                                                                                                                           |
| Telegram account risk | One personal account serves every listener. Heavy use can get it rate-limited or restricted. ButterDB's anonymous limiter (50 requests per second per client) and peers help. Start small; the same command can target Cloudflare R2 instead. |
| ButterDB status       | Beta. Keep the original song files; the store is not the only copy.                                                                                                                                                                           |
| Legal content         | Unchanged: only CC, public-domain or artist-licensed songs with license and source (CLAUDE.md rule 1).                                                                                                                                        |

## 6. Build plan

Each step ships with tests and its own commit; `pnpm lint && pnpm typecheck && pnpm test` pass before each commit.

| #   | Step                                                                                                                         | Where                         | Verified by                               |
| --- | ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ----------------------------------------- |
| 1   | S3 request signing (SigV4), dependency-free on Web Crypto                                                                    | `packages/core/src/s3/`       | Amazon's published SigV4 test vectors     |
| 2   | Small S3 client over `fetch`: PUT, HEAD, typed errors, timeouts                                                              | `packages/core/src/s3/`       | Unit tests with a fake `fetch`            |
| 3   | `pnpm catalog:push-butterdb`: upload songs and torrents, skip existing, then re-sign the catalog with the common-store links | `apps/seeder`                 | Integration test against a local ButterDB |
| 4   | ButterDB setup guide: bucket `swarmplay-music`, scoped key, public-read policy, CORS, `s3.public_url`, Tailscale Funnel      | `docs/guide/cloud-storage.md` | Followed end to end on the owner's Mac    |
| 5   | End-to-end check: with no peers online, a channel song plays "from the web seed" on the web app and on the phone             | both apps                     | Manual run, results recorded              |

No app code changes are expected: both apps already play from catalog links and verify SHA-256.

### New dependencies

None planned. SigV4 uses Web Crypto (HMAC-SHA256, SHA-256), available in Node.

## 7. Out of scope

- Per-user private libraries.
- A second Telegram account as a mirror (ButterDB's planned replica feature).

## 8. Why not private uploads into the common account

Letting every user upload their own music into the owner's account would need a server holding the key, user accounts,
per-user limits and upload moderation. That breaks Swarmplay's no-server, no-accounts design (CLAUDE.md), and makes the
owner responsible for whatever users upload, with the whole store at risk if Telegram restricts the account.

## 9. Open questions for the owner

1. Approve the plan as written?
2. Bucket name `swarmplay-music`?
3. Tailscale Funnel (recommended) or Cloudflare Tunnel for the public address?
