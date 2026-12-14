/**
 * `pnpm dashboard`: the local publisher dashboard. Loopback only; it reads your ButterDB and channel keys on the
 * server side and never sends them to the page. See docs/publisher-dashboard.md.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { blockedFile, readJson, signCatalog } from '../catalog-sign';
import { readAudioTags } from '@swarmplay/core';
import { loadConfig } from '../config';
import { butterClient, loadButterConfig } from '../push-butterdb';
import { readSeed } from '../seed-file';
import { measureFileLoudness } from '../loudness-file';
import { ActionError, addSong, blockSong, type DashCtx } from './actions';
import { setMirrors } from './mirrors';
import { mirrorOnSite, siteMirrorOptionsFromEnv } from './site-mirror';
import { checkSources } from './source-check';
import { cookieValue, hostAllowed, newToken, originAllowed, tokenOk } from './guard';
import { checkHealth, readCatalog } from './health';
import { joinSongs } from './songs';
import { licenseFromSource } from './source';
import { PAGE } from './ui';
import { isMain } from '../is-main';

const PORT = Number(process.env.DASHBOARD_PORT ?? 3200);
const MAX_UPLOAD = 150 * 1024 * 1024;
const COOKIE = 'swarmplay_dash';

const send = (res: ServerResponse, status: number, body: unknown, type = 'application/json') => {
  res.writeHead(status, {
    'content-type': `${type}; charset=utf-8`,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-security-policy':
      "default-src 'self'; media-src https: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'",
  });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > limit) throw new ActionError('File too large for the dashboard (150 MB max).');
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

export interface RunningDashboard {
  /** The one-time link (contains the token) to open the dashboard. */
  url: string;
  close: () => Promise<void>;
}

/** Start the dashboard on 127.0.0.1. Used by `pnpm dashboard` and by `pnpm studio`. */
export function startDashboard(port: number = PORT): Promise<RunningDashboard> {
  const cfg = loadConfig();
  const b = loadButterConfig();
  const ctx: DashCtx = {
    s3: butterClient(b),
    b,
    seedJson: cfg.seedJson,
    audioDir: join(cfg.repoRoot, 'catalog', 'audio'),
    repoRoot: cfg.repoRoot,
    blockedFile,
    trackers: cfg.trackers,
    sign: signCatalog,
    measureLoudness: (file) => measureFileLoudness(file),
  };
  const catalogFile = join(cfg.repoRoot, 'apps', 'web', 'public', 'catalog', 'default.json');
  const token = newToken();

  const songs = async () => {
    const seed = readSeed(cfg.seedJson).tracks;
    const cat = readCatalog(catalogFile);
    return joinSongs({
      objects: await ctx.s3.listObjects(b.bucket),
      seed,
      catalogHashes: new Set(cat?.manifest.tracks.map((t) => t.sha256) ?? []),
      blocked: new Set(readJson<string[]>(blockedFile, [])),
      publicBase: `${b.publicUrl}/${b.bucket}`,
    });
  };

  const server = createServer((req, res) => {
    void (async () => {
      try {
        if (!hostAllowed(req.headers.host, port)) return send(res, 400, { error: 'bad host' });
        if (!originAllowed(req.headers.origin, port))
          return send(res, 403, { error: 'bad origin' });
        const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);

        // First visit: the printed link carries the token; trade it for a cookie and drop it from the URL.
        if (url.searchParams.has('token')) {
          if (!tokenOk(url.searchParams.get('token') ?? undefined, token))
            return send(res, 403, { error: 'bad token' });
          res.writeHead(302, {
            location: '/',
            'set-cookie': `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/`,
          });
          return void res.end();
        }
        if (!tokenOk(cookieValue(req.headers.cookie, COOKIE), token))
          return send(
            res,
            403,
            'Open the link printed in the terminal (it contains the token).',
            'text/plain',
          );

        if (req.method === 'GET' && url.pathname === '/') return send(res, 200, PAGE, 'text/html');
        if (req.method === 'GET' && url.pathname === '/api/songs')
          return send(res, 200, await songs());
        if (req.method === 'GET' && url.pathname === '/api/sources')
          return send(res, 200, await checkSources(readSeed(cfg.seedJson).tracks));
        if (req.method === 'GET' && url.pathname === '/api/health')
          return send(res, 200, await checkHealth(ctx, catalogFile));

        // Changes need the custom header too, so a plain cross-site form post cannot trigger them.
        if (req.method === 'POST') {
          if (req.headers['x-dashboard'] !== '1')
            return send(res, 403, { error: 'missing header' });
          if (url.pathname === '/api/probe') {
            // Read the file's own tags so the form can be pre-filled; nothing is stored.
            const bytes = await readBody(req, MAX_UPLOAD);
            return send(res, 200, readAudioTags(new Uint8Array(bytes)));
          }
          if (url.pathname === '/api/source') {
            const body = JSON.parse((await readBody(req, 4096)).toString('utf8')) as {
              url?: string;
            };
            try {
              return send(res, 200, await licenseFromSource(String(body.url ?? '')));
            } catch (e) {
              return send(res, 200, {
                license: null,
                note: e instanceof Error ? e.message : 'Could not read that page.',
              });
            }
          }
          if (url.pathname === '/api/add') {
            const q = url.searchParams;
            const bytes = await readBody(req, MAX_UPLOAD);
            const out = await addSong(
              ctx,
              {
                fileName: q.get('fileName') ?? '',
                title: q.get('title') ?? '',
                artist: q.get('artist') ?? '',
                album: q.get('album') ?? undefined,
                durationS: Number(q.get('durationS')),
                bitrateKbps: Number(q.get('bitrateKbps')),
                license: q.get('license') ?? '',
                licenseUrl: q.get('licenseUrl') ?? undefined,
                sourceUrl: q.get('sourceUrl') ?? '',
                ownWork: q.get('ownWork') === '1',
              },
              new Uint8Array(bytes),
            );
            return send(res, 200, out);
          }
          if (url.pathname === '/api/site-mirror') {
            const body = JSON.parse((await readBody(req, 4096)).toString('utf8')) as {
              sha256?: string;
            };
            return send(
              res,
              200,
              await mirrorOnSite(ctx, body.sha256 ?? '', siteMirrorOptionsFromEnv()),
            );
          }
          if (url.pathname === '/api/mirrors') {
            const body = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8')) as {
              sha256?: string;
              mirrors?: unknown;
            };
            return send(res, 200, await setMirrors(ctx, body.sha256 ?? '', body.mirrors));
          }
          if (url.pathname === '/api/block') {
            const body = JSON.parse((await readBody(req, 4096)).toString('utf8')) as {
              sha256?: string;
              deleteFromBucket?: boolean;
            };
            return send(
              res,
              200,
              await blockSong(ctx, body.sha256 ?? '', body.deleteFromBucket === true),
            );
          }
        }
        send(res, 404, { error: 'not found' });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        // Our own validation errors are user-facing; anything else is reported briefly without internals.
        send(res, e instanceof ActionError ? 400 : 500, { error: msg });
      }
    })();
  });

  return new Promise((resolve, reject) => {
    server.once('error', (e: NodeJS.ErrnoException) =>
      reject(
        e.code === 'EADDRINUSE'
          ? new Error(
              `Port ${port} is busy: is the dashboard already running? (set DASHBOARD_PORT to use another)`,
            )
          : e,
      ),
    );
    server.listen(port, '127.0.0.1', () =>
      resolve({
        url: `http://127.0.0.1:${port}/?token=${token}`,
        close: () => new Promise<void>((done) => server.close(() => done())),
      }),
    );
  });
}

if (isMain(import.meta.url)) {
  startDashboard()
    .then((d) => {
      console.log(`Swarmplay dashboard (this Mac only): ${d.url}`);
      console.log('Open that link once; Ctrl-C stops the dashboard.');
    })
    .catch((e: unknown) => {
      console.error(e instanceof Error ? e.message : e);
      process.exit(1);
    });
}
