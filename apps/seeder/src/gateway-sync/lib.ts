/**
 * Pure helpers for `pnpm catalog:sync-gateway` (kept side-effect free so they are unit-tested).
 */
import { extname } from 'node:path';
import { ALLOWED_LICENSES, isHttpUrl } from '@swarmplay/core';
import { FORMAT_BY_EXT } from '../dashboard/actions';

export interface GatewaySyncConfig {
  /** Where this machine reaches the gateway, e.g. http://127.0.0.1:8787. */
  baseUrl: string;
  /** What listeners use: the gateway's public https address. */
  publicUrl: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** License applied to new songs found in the bucket (watcher). Absent = new songs are only listed. */
  autoAdd: { license: string; licenseUrl?: string; source?: string; ownWork: boolean } | null;
}

/** Validate ~/.swarmplay/gateway.json; throws a short, actionable message. */
export function parseGatewayConfig(raw: unknown, where: string): GatewaySyncConfig {
  const o = (raw ?? {}) as Record<string, unknown>;
  const str = (k: string): string => {
    const v = o[k];
    if (typeof v !== 'string' || !v.trim()) throw new Error(`${where}: "${k}" is missing`);
    return v.trim().replace(/\/+$/, '');
  };
  const publicUrl = str('publicUrl');
  // The phone apps refuse non-https song links, and browsers block mixed content.
  if (!publicUrl.startsWith('https://')) throw new Error(`${where}: "publicUrl" must be https://`);
  return {
    baseUrl: str('baseUrl'),
    publicUrl,
    bucket: str('bucket'),
    accessKeyId: str('accessKeyId'),
    secretAccessKey: str('secretAccessKey'),
    autoAdd: parseAutoAdd(o.autoAdd, where),
  };
}

/** Rule 1 still holds for automatic adds: a known license, and either a source page or the own-work statement. */
export function parseAutoAdd(raw: unknown, where: string): GatewaySyncConfig['autoAdd'] {
  if (raw === undefined || raw === null) return null;
  const a = raw as Record<string, unknown>;
  const license = typeof a.license === 'string' ? a.license : '';
  if (!(ALLOWED_LICENSES as readonly string[]).includes(license))
    throw new Error(`${where}: autoAdd.license must be one of ${ALLOWED_LICENSES.join(', ')}`);
  const ownWork = a.ownWork === true;
  const source = typeof a.source === 'string' ? a.source : undefined;
  if (!ownWork && !isHttpUrl(source))
    throw new Error(`${where}: autoAdd needs "ownWork": true or a "source" link`);
  const licenseUrl = typeof a.licenseUrl === 'string' ? a.licenseUrl : undefined;
  return { license, ownWork, ...(source ? { source } : {}), ...(licenseUrl ? { licenseUrl } : {}) };
}

/** Only files the catalog can play are considered; anything else in the bucket is ignored. */
export const isAudioKey = (key: string): boolean =>
  Object.hasOwn(FORMAT_BY_EXT, extname(key).toLowerCase());

/** Cache key for a stored object's hash: the same name, size and ETag mean the same bytes. */
export const hashCacheKey = (o: { key: string; size: number; etag: string }): string =>
  `${o.key}|${o.size}|${o.etag}`;

/**
 * Duration of a FLAC file from its STREAMINFO block (first 26 bytes), or null if it is not FLAC.
 * STREAMINFO: sample rate is 20 bits at byte 18; total samples is 36 bits ending at byte 25.
 */
export function flacDurationSeconds(head: Uint8Array): number | null {
  const b = (i: number): number => head[i] ?? 0;
  if (head.length < 26 || String.fromCharCode(b(0), b(1), b(2), b(3)) !== 'fLaC') return null;
  const sampleRate = (b(18) << 12) | (b(19) << 4) | (b(20) >> 4);
  const totalSamples =
    (b(21) & 0x0f) * 2 ** 32 + ((b(22) << 24) >>> 0) + (b(23) << 16) + (b(24) << 8) + b(25);
  if (!sampleRate || !totalSamples) return null;
  return totalSamples / sampleRate;
}

export const slugify = (s: string): string =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'song';
