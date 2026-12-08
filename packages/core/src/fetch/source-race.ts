import { FetchAbortedError } from '../result';

export interface ProbeOutcome {
  ok: boolean;
  /** Time until the source answered (or gave up), in ms. */
  ms: number;
}

export interface RaceOptions {
  /** Start the next source if the current ones have not answered after this long. */
  hedgeMs: number;
  /** At most this many probes at once (2 = the leader plus one backup). */
  maxInFlight?: number;
  signal?: AbortSignal;
  /** Called with every outcome that arrived before the race was decided (losers still running are not reported). */
  onOutcome?: (url: string, outcome: ProbeOutcome) => void;
}

/**
 * A hedged race over sources ordered best first: probe the leader; if it has not answered within `hedgeMs`, also
 * probe the next one, and take whichever answers OK first. A source that fails starts the next one at once.
 *
 * Why hedge instead of probing everything at once: firing at every mirror on every play wastes their bandwidth
 * and skews their health record. Why not strictly one at a time: a source that hangs would then cost a full probe
 * timeout before the next is even asked. Hedging costs one extra request only when the leader is slow, which is
 * exactly when it pays off (the "tail at scale" technique).
 *
 * Resolves with the winning URL, or null when every source failed. Rejects with FetchAbortedError if `signal` fires.
 */
export function raceSources(
  order: readonly string[],
  probe: (url: string, signal: AbortSignal) => Promise<ProbeOutcome>,
  opts: RaceOptions,
): Promise<string | null> {
  const maxInFlight = Math.max(1, opts.maxInFlight ?? 2);
  if (order.length === 0) return Promise.resolve(null);
  return new Promise<string | null>((resolve, reject) => {
    const running = new Set<AbortController>();
    const timers: ReturnType<typeof setTimeout>[] = [];
    let next = 0;
    let inFlight = 0;
    let settled = false;

    const finish = (done: () => void) => {
      if (settled) return;
      settled = true;
      timers.forEach(clearTimeout);
      running.forEach((c) => c.abort()); // stop the losers still in flight
      opts.signal?.removeEventListener('abort', onAbort);
      done();
    };
    const onAbort = () => finish(() => reject(new FetchAbortedError()));

    const launch = () => {
      if (settled || next >= order.length || inFlight >= maxInFlight) return;
      const url = order[next++] as string;
      inFlight++;
      const ctrl = new AbortController();
      running.add(ctrl);
      timers.push(setTimeout(launch, opts.hedgeMs));
      probe(url, ctrl.signal)
        .catch((): ProbeOutcome => ({ ok: false, ms: 0 }))
        .then((outcome) => {
          running.delete(ctrl);
          inFlight--;
          if (settled) return;
          opts.onOutcome?.(url, outcome);
          if (outcome.ok) return finish(() => resolve(url));
          if (next < order.length) launch();
          else if (inFlight === 0) finish(() => resolve(null));
        });
    };

    if (opts.signal?.aborted) return onAbort();
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    launch();
  });
}
