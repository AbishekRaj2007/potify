# Prompt: "Import from my TDrive" (optional add-on)

Paste everything below the line into a new Claude Code session opened in this repo. It is written so the session can work alone, but it stops at the points where your decision is needed.

---

## Goal

Add an **optional** feature to Swarmplay: the user can pick songs from their own **TDrive** (a separate project that stores files in the user's own Telegram account, installed at `~/TDrive`, upstream `github.com/jeetrex17/TDrive`) and share or play them through the normal Swarmplay path. TDrive is a personal, on-device library source. It is NOT a server, a CDN, or a replacement for the always-on seeder.

Read `CLAUDE.md` and `plan.md` first and follow them. Add this as a new decision in `docs/decisions.md` (next free number) and a README section. Do not skip the phase-gate or working-agreement rules (restate the plan in 3-5 bullets, propose before adding a dependency, run `pnpm lint && pnpm typecheck && pnpm test` before every commit).

## What TDrive offers (from its README and docs; verify against the source before relying on any of it)

- Desktop app and CLI. `tdrive mount` (or the app's Mount button) starts a **private localhost WebDAV endpoint** and attaches the drive to the OS. Personal drives are read/write, shared drives read-only.
- Media can be streamed from Telegram with byte ranges. Files over 2 GB are split into parts and presented as one file. Personal-drive files can be client-side encrypted (XChaCha20-Poly1305) and need a vault password.
- Source to read: `~/TDrive/internal/app/mount.go`, `~/TDrive/backend/mountdav/`, `~/TDrive/backend/mountadapter/`, `~/TDrive/docs/architecture/transfers-and-mounts.md` and `media-streaming.md`.

## Step 0: spike first (nothing is committed until this is answered)

Answer these with evidence (run TDrive locally, use `curl -i` and a throwaway HTML page served from `http://localhost:3100`), and write the results in `docs/decisions.md` as a short note:

1. **Address and port.** Which host and port does the WebDAV endpoint listen on? Fixed or random per run? How would the web app learn it (user types it in Settings? TDrive prints it?).
2. **Auth.** Does the endpoint require a token, Basic auth or nothing? If a secret is needed, it must never reach `NEXT_PUBLIC_` variables or git (CLAUDE.md rules 2 and 3). It may be typed by the user and held in memory only, or kept in IndexedDB settings on the device.
3. **CORS.** Does a request from the Swarmplay origin (`http://localhost:3100` in dev, the Vercel domain in production) succeed? Check `OPTIONS`, `PROPFIND`, `GET`, and `Access-Control-Allow-Origin/Headers/Methods`. If it fails, list the options and trade-offs and **stop and ask me**: (a) a small upstream change in TDrive, (b) a tiny local bridge process, (c) do nothing and only support a TDrive folder that is already a normal local folder through the existing "Folder" picker. Do not pick (a) or (b) without asking (it changes architecture and may add a dependency).
4. **Mixed content and Private Network Access.** A production `https://` page calling `http://127.0.0.1` is allowed by Chrome and Firefox for loopback, but Safari blocks it. Confirm in Chrome and Firefox, state clearly that Safari/iOS will not support this, and make the feature hidden or disabled with a clear message where it can't work.
5. **Range requests.** Does `GET` with `Range: bytes=0-1023` return `206` with correct `Content-Range`? Does reading the last bytes work (needed for M4A with the index at the end)?
6. **Encrypted and locked drives.** What does the endpoint return while the vault is locked? The feature must show "Unlock your drive in TDrive first" rather than failing silently.

If the spike shows the feature can't work from a browser without changes I haven't approved, stop and report. That is a valid outcome.

## Scope (only if the spike passes)

### 1. Core (`packages/core`, framework-free, unit-tested in the same change)

- `tdrive/webdav.ts`: pure helpers to parse a `PROPFIND` multistatus XML response (use the platform `DOMParser` in the web layer and keep core free of DOM types by accepting an already-parsed structure, or write a small tolerant parser; no new dependency without a one-line justification) into `{ path, name, isDir, size, modifiedAt }`.
- Filter to audio: reuse the existing extension list from `apps/web/src/lib/music/tagged-files.ts` (`mp3|m4a|aac|wav|flac|ogg|oga|opus|webm`). Never trust the extension or the server's MIME type; the real check is the file header in `planFor` (see `apps/web/src/lib/publisher/sniff.ts`).
- Hostile input: huge listings, absurd depth, path traversal (`..`), non-UTF-8 names, XML entity tricks. Cap listing size and depth; unit-test each case.

### 2. Web client (`apps/web`, `'use client'`, no server code)

- `lib/tdrive/client.ts`: `connect({ baseUrl, secret? })`, `list(path)`, `fetchFile(path, { signal })` using `fetch` with `AbortController` and timeouts (CLAUDE.md: P2P/network code assumes things vanish). Restrict `baseUrl` to loopback (`localhost`, `127.0.0.1`, `[::1]`) over `http:`; refuse anything else so the feature can never be pointed at a remote server by a crafted link.
- Reading a file for import: stream with Range into memory up to the existing `MAX_FILE_BYTES` (100 MB), then pass the bytes as a `File` into the **existing** `usePublisher().addTrack(...)` path (and `useTaggedFiles` for tags). Do not write audio anywhere except through that path and `CacheManager` (rule 4). Do not add a second copy of the dedupe, tag, cover or lossless logic.
- Everything imported goes through the normal license question and rights attestation. TDrive is a source of bytes, not a license. The sha256 is computed on the bytes after import as today (rule 5).
- Never offer encrypted or private TDrive content to the swarm without the user having picked those exact files and passed the license step. No background scanning, no auto-import, no remembering the file list beyond the session.
- Persist only the base URL (not the secret) in the existing settings store (IndexedDB). If a secret is required, keep it in memory.

### 3. UI

- On **Nearby** (`NearbyImport.tsx`) and **My music**: a third button next to "Songs" and "Folder": **"From TDrive"**. It opens a panel: connect (address field, prefilled if remembered), a folder browser with checkboxes (audio files only), total size, and an "Import selected" button. Show per-file progress and errors in the same `role="status"` / `role="alert"` style as the rest of the app.
- Clear states: not reachable ("Open TDrive and press Mount, then try again"), locked vault, blocked by browser (explain Safari), empty folder, over-size files skipped with the reason.
- Short, honest note in the panel: "Your music stays in your Telegram account. Swarmplay reads it through the TDrive app running on this computer; nothing is sent to a Swarmplay server." Add a line that using Telegram is subject to Telegram's terms.

### 4. Out of scope (do not build)

- Using TDrive as a public web seed, CDN or the baseline for other listeners (it's localhost-only and Telegram's terms don't fit).
- Writing to TDrive / backup to TDrive (a possible later task; mention it in `docs/decisions.md` as deferred).
- Any server, account, or database. Any scraping or copyrighted content.

## Tests (required)

- Core unit tests for the PROPFIND parser and audio filter, including malformed and hostile input.
- Web unit tests for `client.ts` with a fake `fetch`: loopback-only enforcement, timeout/abort, 206 handling, error mapping (unreachable, 401/403, locked).
- One E2E (Playwright) that starts a tiny fake WebDAV server (Node, in the test, serving 2 generated tones with `Range` support and the CORS headers the spike found) and checks: connect, browse, import one file, it appears under "You are sharing", and a second browser on the same network can play it. Reuse `apps/web/e2e/fixtures.mjs` for the tones. Do not require a real Telegram account in tests.
- Run `pnpm lint && pnpm typecheck && pnpm test` and `pnpm test:e2e`. Report real numbers and anything not verified (especially: a real TDrive instance, Safari, and a locked vault).

## Commits

Small, imperative commits, e.g. `TDrive 1/7: spike findings in docs/decisions.md`, `TDrive 2/7: core PROPFIND parser + audio filter (with hostile-input tests)`, ... Do **not** push; I'll say "Push them" (pushing `main` deploys to Vercel). Never commit `apps/web/public/catalog/default.json` changes from E2E runs or `.claude/`.

## Definition of done

- Spike results recorded; decision entry and README section written.
- Feature works end to end against a fake WebDAV server in E2E, and manually against my real TDrive (I'll try this part; tell me exactly how).
- No secrets in git or in `NEXT_PUBLIC_` variables; loopback-only; encrypted content is never shared without the license step.
- Final message: what changed, what was verified, what wasn't, and what's next.
