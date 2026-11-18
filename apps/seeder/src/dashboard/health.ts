/** Health screen data: is ButterDB up, is the public address reachable, is CORS on, how much is stored. */
import { existsSync, readFileSync } from 'node:fs';
import type { SignedManifest } from '@swarmplay/core';
import type { DashCtx } from './actions';

export interface Health {
  bucket: string;
  local: { ok: boolean; error?: string };
  public: { ok: boolean; status?: number; error?: string };
  cors: { ok: boolean; origin: string };
  objects: number;
  bytes: number;
  catalog: { tracks: number; blocked: number; seq: number; updatedAt: string } | null;
}

/** Any HTTP answer from ButterDB (even 403) proves the tunnel reaches it; 502/503/504 come from the tunnel itself. */
export const reached = (status: number): boolean => ![502, 503, 504].includes(status);

export function readCatalog(path: string): SignedManifest | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as SignedManifest;
  } catch {
    return null;
  }
}

export async function checkHealth(
  ctx: DashCtx,
  catalogFile: string,
  fetchFn: typeof fetch = fetch,
  webOrigin = 'http://localhost:3100',
): Promise<Health> {
  const h: Health = {
    bucket: ctx.b.bucket,
    local: { ok: false },
    public: { ok: false },
    cors: { ok: false, origin: webOrigin },
    objects: 0,
    bytes: 0,
    catalog: null,
  };
  try {
    const objects = await ctx.s3.listObjects(ctx.b.bucket);
    h.local = { ok: true };
    h.objects = objects.length;
    h.bytes = objects.reduce((n, o) => n + o.size, 0);
  } catch (e) {
    h.local = { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  const probe = `${ctx.b.publicUrl}/${ctx.b.bucket}/health-probe`;
  try {
    const r = await fetchFn(probe, { method: 'HEAD', signal: AbortSignal.timeout(10_000) });
    h.public = { ok: reached(r.status), status: r.status };
    const c = await fetchFn(probe, {
      method: 'OPTIONS',
      headers: { origin: webOrigin, 'access-control-request-method': 'GET' },
      signal: AbortSignal.timeout(10_000),
    });
    const allow = c.headers.get('access-control-allow-origin');
    h.cors.ok = allow === webOrigin || allow === '*';
  } catch (e) {
    h.public = { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  const cat = readCatalog(catalogFile);
  if (cat)
    h.catalog = {
      tracks: cat.manifest.tracks.length,
      blocked: cat.manifest.blocked.length,
      seq: cat.manifest.seq,
      updatedAt: cat.manifest.updatedAt,
    };
  return h;
}
