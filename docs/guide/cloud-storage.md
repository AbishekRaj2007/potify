# Cloud storage setup (ButterDB)

One-time setup so channel songs play from your shared ButterDB bucket. Background: `docs/cloud-storage-butterdb.md`.

## 1. ButterDB (already done: bucket created)

In ButterDB, for your bucket (suggested name `swarmplay-music`):

1. **Access key** scoped to that one bucket, with write access. Note its key id and secret.
2. **Public-read policy** allowing only `s3:GetObject` (and HEAD) for everyone. Nothing private goes in this bucket.
3. **CORS**: allow `GET`/`HEAD` with `Range` from `https://swarmplay.vercel.app` and `http://localhost:3100`.
4. Set `s3.public_url` (`BUTTERDB_S3_PUBLIC_URL`) to your public https address and run `butterdbd check-config`.

## 2. Public https address

Free option, no domain: **Tailscale Funnel**. Find ButterDB's S3 port in its config, then:

```bash
tailscale funnel --bg <s3-port>
```

It prints `https://<machine>.<tailnet>.ts.net`. Listeners need this to be https; the phone apps refuse http links.

## 3. Publisher config (outside the repo)

Create `~/.swarmplay/butterdb.json`, then `chmod 600` it (the command refuses a readable file):

```json
{
  "endpoint": "http://127.0.0.1:<s3-port>",
  "publicUrl": "https://<machine>.<tailnet>.ts.net",
  "bucket": "swarmplay-music",
  "region": "us-east-1",
  "accessKeyId": "<key id>",
  "secretAccessKey": "<secret>"
}
```

`endpoint` is where this Mac reaches ButterDB; `publicUrl` is what listeners use. `region` must equal `s3.region`.

## 4. Publish

```bash
pnpm catalog:publish           # hash files, build .torrent files, sign
pnpm catalog:push-butterdb     # upload to the bucket, point the catalog at it, re-sign
```

Re-running skips files already stored. Commit the updated `apps/web/public/catalog/default.json` and deploy.

## 5. Check

Stop other peers, open the app, play a channel song: it should report playing from the web seed. Try a song URL
directly: `curl -I https://<machine>.<tailnet>.ts.net/swarmplay-music/<sha256>.m4a` should return 200.

## 6. Dashboard (optional)

For a visual view of the store (songs, health, add and take down), run:

```bash
pnpm dashboard
```

Open the link it prints (it contains a one-time token). It works only on this Mac and needs ButterDB and the tunnel to be on.
To list the bucket in the terminal instead: `pnpm catalog:ls-butterdb`.

## 7. One command for everything

```bash
pnpm studio
```

It reuses ButterDB if it is running (or starts it and waits until it answers), makes sure the Tailscale Funnel is on,
then starts the dashboard and opens it. Ctrl-C stops only what it started; the Funnel stays on. Add `--no-open` to skip
opening the browser. Paths can be changed with `BUTTERDBD_BIN`, `BUTTERDB_CONFIG` and `TAILSCALE_BIN`.

To have ButterDB start whenever you log in (and restart if it stops):

```bash
pnpm studio:login install
```

Stop any ButterDB you started by hand first. `pnpm studio:login status` shows the state; `pnpm studio:login uninstall`
removes it. The log is `~/.swarmplay/logs/butterdbd.log`.
