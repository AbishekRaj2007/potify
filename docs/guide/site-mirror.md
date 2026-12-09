# Mirror songs on your own site

A song whose only link is your Mac (ButterDB through the Tailscale Funnel) stops playing for new listeners when the
Mac is off. The deployed web app can serve a copy too, for free, as a **mirror** (`docs/multi-source.md`). Listeners'
apps then pick whichever link answers fastest and switch if one fails.

## Once

Add your site's address to the environment the dashboard runs in (for example `apps/web/.env.local`, or export it):

```bash
SITE_URL=https://you.vercel.app
SITE_MIRROR_MAX_MB=10
```

`SITE_URL` must be https: phones refuse plain http.

## For each song

1. Start the dashboard (`pnpm studio` or `pnpm dashboard`) and open **Songs**.
2. Press **Mirror on site** on the song. The dashboard:
   - checks the local file still matches the catalog's SHA-256 and its real format,
   - refuses files over `SITE_MIRROR_MAX_MB`,
   - copies it to `apps/web/public/mirror/<sha256>.<ext>`,
   - adds `<SITE_URL>/mirror/<sha256>.<ext>` as a mirror and re-signs the catalog.
3. Commit and deploy, so the site actually serves the file:

```bash
git add apps/web/public/mirror apps/web/public/catalog/default.json catalog/seed.json
```

```bash
git commit -m "Mirror <song> on the site"
```

Until the deploy finishes, the new link fails and apps simply use the other one.

## Limits

- **Only songs you may share** (CLAUDE.md rule 1): the copy is published by your site.
- **Keep files small.** Free hosts limit file size and monthly bandwidth; a 3-5 MB MP3 or AAC file fits, a 50 MB FLAC
  usually does not. Check your host's current free-plan limits.
- **Same bytes only.** A mirror must be the identical file; every download is checked against the catalog hash, and a
  mirror serving anything else is skipped.
