import { describe, expect, it } from 'vitest';
import { FetchAbortedError } from '../result';
import { raceSources, type ProbeOutcome } from './source-race';

/** A fake probe: each URL answers after `delay` ms with ok/fail, and honours abort. */
function fakeProbe(plan: Record<string, { delay: number; ok: boolean }>) {
  const started: string[] = [];
  const aborted: string[] = [];
  const probe = (url: string, signal: AbortSignal) =>
    new Promise<ProbeOutcome>((resolve, reject) => {
      started.push(url);
      const p = plan[url] ?? { delay: 0, ok: false };
      const t = setTimeout(() => resolve({ ok: p.ok, ms: p.delay }), p.delay);
      signal.addEventListener('abort', () => {
        clearTimeout(t);
        aborted.push(url);
        reject(new Error('aborted'));
      });
    });
  return { probe, started, aborted };
}

describe('raceSources', () => {
  it('asks only the leader when it answers quickly', async () => {
    const f = fakeProbe({ a: { delay: 5, ok: true }, b: { delay: 5, ok: true } });
    expect(await raceSources(['a', 'b'], f.probe, { hedgeMs: 100 })).toBe('a');
    expect(f.started).toEqual(['a']);
  });

  it('starts a backup when the leader is slow, and takes whichever answers first', async () => {
    const f = fakeProbe({ a: { delay: 300, ok: true }, b: { delay: 10, ok: true } });
    expect(await raceSources(['a', 'b', 'c'], f.probe, { hedgeMs: 20 })).toBe('b');
    expect(f.started).toEqual(['a', 'b']);
    expect(f.aborted).toEqual(['a']); // the loser is stopped
  });

  it('moves on at once when a source fails, without waiting for the hedge', async () => {
    const f = fakeProbe({ a: { delay: 1, ok: false }, b: { delay: 1, ok: true } });
    const t0 = Date.now();
    expect(await raceSources(['a', 'b'], f.probe, { hedgeMs: 5000 })).toBe('b');
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it('never has more than two probes in flight', async () => {
    let inFlight = 0;
    let peak = 0;
    const probe = (_u: string, signal: AbortSignal) =>
      new Promise<ProbeOutcome>((resolve) => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        const t = setTimeout(() => {
          inFlight--;
          resolve({ ok: false, ms: 30 });
        }, 30);
        signal.addEventListener('abort', () => clearTimeout(t));
      });
    expect(await raceSources(['a', 'b', 'c', 'd', 'e'], probe, { hedgeMs: 1 })).toBeNull();
    expect(peak).toBe(2);
  });

  it('reports every outcome that decided something, and resolves null when all fail', async () => {
    const f = fakeProbe({ a: { delay: 1, ok: false }, b: { delay: 2, ok: false } });
    const seen: string[] = [];
    const r = await raceSources(['a', 'b'], f.probe, {
      hedgeMs: 100,
      onOutcome: (u, o) => seen.push(`${u}:${o.ok}`),
    });
    expect(r).toBeNull();
    expect(seen).toEqual(['a:false', 'b:false']);
  });

  it('rejects with FetchAbortedError when cancelled', async () => {
    const f = fakeProbe({ a: { delay: 1000, ok: true } });
    const ctrl = new AbortController();
    const p = raceSources(['a'], f.probe, { hedgeMs: 100, signal: ctrl.signal });
    ctrl.abort();
    await expect(p).rejects.toBeInstanceOf(FetchAbortedError);
  });

  it('resolves null for an empty list', async () => {
    expect(await raceSources([], fakeProbe({}).probe, { hedgeMs: 1 })).toBeNull();
  });
});
