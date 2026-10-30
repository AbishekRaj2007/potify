/** Typed results for expected failures (CLAUDE.md: never swallow errors silently). */

export type Result<T, E = string> = { ok: true; value: T } | { ok: false; error: E };

export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
export const err = <E>(error: E): Result<never, E> => ({ ok: false, error });

export class SwarmplayError extends Error {
  constructor(
    readonly code: string,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = new.target.name;
  }
}

export class BlockedTrackError extends SwarmplayError {
  constructor(sha256: string) {
    super('blocked', `This track has been removed (${sha256.slice(0, 8)}).`);
  }
}

export class IntegrityError extends SwarmplayError {
  constructor(expected: string, actual: string) {
    super(
      'integrity',
      `Downloaded file failed verification (expected ${expected.slice(0, 8)}, got ${actual.slice(0, 8)}).`,
    );
  }
}

export class FetchAbortedError extends SwarmplayError {
  constructor() {
    super('aborted', 'The request was cancelled.');
  }
}

export class FetchTimeoutError extends SwarmplayError {
  constructor(what: string, ms: number) {
    super('timeout', `${what} timed out after ${ms} ms.`);
  }
}
