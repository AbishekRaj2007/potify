# Multiple web sources per song

Status: **built** (steps 1-6 below). Recorded as `docs/decisions.md` 0036 (0035 was already taken by `pnpm studio`).
Not built: the dashboard's optional copy to `apps/web/public/audio`, and the manual end-to-end run with `butterdbd`
stopped (step 7).

## 1. The idea

Today a song has one web address (`webSeedUrl`), so if that one origin is down (for example the publisher's Mac running
`butterdbd`), a device that has not saved the song cannot play it.

Give each song **a list of sources**. The first is the primary; the rest are mirrors. Every app tries them in order and
moves on when one fails, so a song plays as long as any one source is up. Any mix of hosts works: your ButterDB tunnel,
the Vercel site itself, a static host, a friend's server.

## 2. Rules that keep it safe

- **Same bytes everywhere.** Every source must serve the identical file. The catalog's SHA-256 and the `.torrent`
  piece hashes are checked on every download (CLAUDE.md rule 5), so a mirror serving a different or damaged file is
  rejected and the next source is tried. A mirror is a convenience, never trusted.
- **https only** for phones (the Android and iPhone apps already refuse plain http); catalog entries with a bad link are
  dropped, as today.
- **At most 8 sources per song**, each at most 2048 characters.
- **Signed.** The list is part of the signed manifest, so only the channel owner can change it.
- **Old files keep working.** `webSeedUrl` stays as the primary; a catalog with no mirrors behaves exactly as now.

## 3. What changes

| Where                                                        | Change                                                                                                                                      |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Catalog format (`packages/core/src/manifest.ts`, `types.ts`) | New optional `mirrors: string[]` next to `webSeedUrl`; one helper `webSeedUrls(track)` returns primary + mirrors, deduplicated              |
| Fetching (`track-fetcher.ts`, `http-transport.ts`)           | Try each source in order for the playable address and for the verified full download; fall through on error or timeout                      |
| Player (`player-service.ts`)                                 | If the audio element fails mid-play on one source, switch to the next                                                                       |
| Swarm                                                        | The `.torrent` carries every source in its `url-list` (BEP-19), so WebTorrent can fetch from any of them                                    |
| Seeder and dashboard                                         | `seed.json` gets `mirrors`; `catalog:build` writes them into the torrent; the dashboard shows each song's sources and can add a mirror link |
| Android and iPhone (`apps/mobile`)                           | Offline download and the player use the list the same way                                                                                   |

## 4. Using the Vercel site as a free extra source

Your build already serves `apps/web/public/audio`. With a small file this gives a source that does not depend on your
Mac:

- The mirror must be the **same file** (same bytes) as the one in ButterDB, so it cannot be a separate smaller
  conversion. Publish a small file (for example 128 kbps AAC, 3-5 MB) to both places.
- A 55 MB lossless FLAC is a poor fit; check Vercel's current free-plan file-size and bandwidth limits before relying on
  it.
- Only songs you may legally share (CLAUDE.md rule 1) go in.

The dashboard can do the copy for you: after an upload, optionally also place the file in `apps/web/public/audio/` and
add `https://swarmplay.vercel.app/audio/<sha256>.<ext>` as a mirror, then you commit and deploy.

## 5. Build plan

Each step ships with tests and its own commit; `pnpm lint && pnpm typecheck && pnpm test` pass before each commit.

| #   | Step                                                                            | Verified by                                                      |
| --- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| 1   | Manifest: parse, validate and sign `mirrors`; `webSeedUrls` helper              | Tampered or malformed lists are rejected; old catalogs unchanged |
| 2   | HTTP transport and fetcher fall through the list                                | Tests with a first source that fails, then works                 |
| 3   | Player switches source on an element error                                      | Unit test of the switch logic                                    |
| 4   | `.torrent` url-list holds all sources; seeder and `catalog:sign` pass `mirrors` | Real-swarm integration test with two web seeds, the first dead   |
| 5   | Dashboard: show sources, add a mirror, optional copy to `public/audio`          | Dashboard tests with a fake bucket                               |
| 6   | Android and iPhone: use the list for streaming and offline download             | Jest tests for source order and fallback                         |
| 7   | Docs and decision 0035; end-to-end check with `butterdbd` stopped               | Manual run, result recorded                                      |

### New dependencies

None.

## 6. Out of scope

- Converting audio inside the app (a mirror must be byte-identical).
- Paid or account-based hosts.
- Removing the `butterdbd` path; it stays the primary.

## 7. Open questions for the owner

1. Approve the plan as written?
2. Name `mirrors`, or a different field name?
3. Which songs do we publish first? The two currently in the catalog are the ones flagged earlier as likely commercial
   releases labelled "own work"; they should be replaced with songs you may legally share, ideally small AAC or MP3
   files so the Vercel mirror is realistic.
