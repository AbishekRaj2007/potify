# Catalog

`seed.json` is the starter catalog. It is **empty**: the repo ships no sample music or data.

**Hard rule: legal content only.** Every entry needs `license`, `licenseUrl` and `sourceUrl`
(enforced by `pnpm catalog:validate`, which CI runs).

## Publishing a channel (no server, no database)

> Prefer a UI? The app's **/publish** page does everything below in the browser (key, songs, license fields, signing, export). The commands here are the scripted equivalent.

Your catalog is a **signed manifest**: a list of tracks, each with its license and source, plus a blocklist,
signed with your channel's Ed25519 key. Devices pin your public key, verify every update, keep the verified
copy on the device, and search it locally.

```bash
pnpm catalog:keygen     # once: creates catalog/channel.key.json (PRIVATE, git-ignored, back it up)
# add licensed tracks (below), then:
pnpm catalog:publish    # hashes files, builds .torrents, signs, writes apps/web/public/catalog/default.json
```

Edit `catalog/channel.json` to set the channel `name`, `description`, and `reportUrl` (a GitHub issues URL or a
`mailto:` link: there is no server, so "Report" opens this address). To take a file down, add its `sha256` to
`catalog/blocked.json` and run `pnpm catalog:sign`: every subscribed device drops it on its next update.

To share your channel, host `default.json` anywhere over https and give people the file's address plus your public
key (printed by `catalog:keygen`, also in `apps/web/public/catalog/channel.json`). They add it in Settings.
Entries without a valid license and source are ignored by every device.

## Adding real tracks

Pick tracks from Jamendo, Free Music Archive or the Internet Archive. For each one:

1. Confirm the license on the track's own page (CC0, CC-BY, CC-BY-SA, public domain, or written artist permission).
   Avoid NC/ND licenses if the project might ever be monetized.
2. Keep the original if it is MP3, AAC (.m4a) or FLAC. Convert anything else to FLAC (lossless): `ffmpeg -i in.wav -c:a flac -map_metadata -1 out.flac`.
   (Hand-made catalogs below still use AAC `.m4a`; for a FLAC entry set `format: "flac"` and the right `bitrateKbps`.)
3. Put the file in `catalog/audio/` and add an entry to `seed.json`:
   `id` (uuid), `slug`, `title`, `artist`, `album`, `durationS`, `format: "aac"`, `bitrateKbps: 128`,
   `license`, `licenseUrl` (the license deed), `sourceUrl` (the track's page), `file: "catalog/audio/<name>.m4a"`,
   and `infohash`, `sha256`, `sizeBytes`, `torrentUrl`, `webSeedUrl` as `null`. Optionally `mirrors`: up to 8 https
   links serving the identical file, tried after `webSeedUrl` (`docs/multi-source.md`; the dashboard can set them).
4. Run `pnpm catalog:validate && pnpm catalog:publish` (hashes the files, builds `.torrent` files, fills in the nulls, signs the catalog).

Do not add anything you cannot link a license for. When in doubt, leave it out.
