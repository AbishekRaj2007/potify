/** Pure queue logic (shuffle/repeat/next/prev) so the player store is thin and testable. */

export type RepeatMode = 'off' | 'all' | 'one';

export interface QueueState {
  ids: string[];
  /** Playback order as indexes into ids (identity unless shuffled). */
  order: number[];
  /** Position within `order`; -1 means nothing playing yet. */
  pos: number;
  shuffle: boolean;
  repeat: RepeatMode;
}

export const emptyQueue = (): QueueState => ({
  ids: [],
  order: [],
  pos: -1,
  shuffle: false,
  repeat: 'off',
});

const identity = (n: number) => Array.from({ length: n }, (_, i) => i);

/** Fisher-Yates with an injectable RNG (deterministic in tests). */
export function shuffled(
  n: number,
  keepFirst: number | null,
  rng: () => number = Math.random,
): number[] {
  const rest = identity(n).filter((i) => i !== keepFirst);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [rest[i], rest[j]] = [rest[j] as number, rest[i] as number];
  }
  return keepFirst === null ? rest : [keepFirst, ...rest];
}

export function setQueue(
  s: QueueState,
  ids: string[],
  startIndex: number,
  rng?: () => number,
): QueueState {
  const start = Math.min(Math.max(0, startIndex), Math.max(0, ids.length - 1));
  if (ids.length === 0) return { ...s, ids: [], order: [], pos: -1 };
  const order = s.shuffle ? shuffled(ids.length, start, rng) : identity(ids.length);
  return { ...s, ids: [...ids], order, pos: s.shuffle ? 0 : start };
}

export const currentId = (s: QueueState): string | null =>
  s.pos >= 0 ? (s.ids[s.order[s.pos] ?? -1] ?? null) : null;

/** The track that will play after the current one (prefetch target). Null at the end with repeat off. */
export function peekNext(s: QueueState): string | null {
  if (s.ids.length === 0) return null;
  if (s.repeat === 'one') return currentId(s);
  const nextPos = s.pos + 1;
  if (nextPos < s.order.length) return s.ids[s.order[nextPos] ?? -1] ?? null;
  return s.repeat === 'all' ? (s.ids[s.order[0] ?? -1] ?? null) : null;
}

/** `auto` = the track ended on its own (repeat-one replays); manual skips always move on. */
export function next(s: QueueState, auto = false): QueueState {
  if (s.ids.length === 0) return s;
  if (auto && s.repeat === 'one') return s;
  const nextPos = s.pos + 1;
  if (nextPos < s.order.length) return { ...s, pos: nextPos };
  if (s.repeat === 'all' || (!auto && s.repeat === 'one')) return { ...s, pos: 0 };
  return { ...s, pos: -1 }; // end of queue
}

export function prev(s: QueueState): QueueState {
  if (s.ids.length === 0) return s;
  if (s.pos > 0) return { ...s, pos: s.pos - 1 };
  return s.repeat === 'all' ? { ...s, pos: s.order.length - 1 } : { ...s, pos: Math.max(0, s.pos) };
}

export function enqueue(s: QueueState, id: string): QueueState {
  const ids = [...s.ids, id];
  return { ...s, ids, order: [...s.order, ids.length - 1], pos: s.pos };
}

export function playNext(s: QueueState, id: string): QueueState {
  const ids = [...s.ids, id];
  const idx = ids.length - 1;
  const order = [...s.order];
  order.splice(s.pos + 1, 0, idx);
  return { ...s, ids, order };
}

export function removeAt(s: QueueState, orderPos: number): QueueState {
  const idx = s.order[orderPos];
  if (idx === undefined) return s;
  const ids = s.ids.filter((_, i) => i !== idx);
  const order = s.order.filter((_, p) => p !== orderPos).map((i) => (i > idx ? i - 1 : i));
  const pos = orderPos < s.pos ? s.pos - 1 : Math.min(s.pos, order.length - 1);
  return { ...s, ids, order, pos: order.length === 0 ? -1 : pos };
}

export function setShuffle(s: QueueState, on: boolean, rng?: () => number): QueueState {
  if (on === s.shuffle) return s;
  const cur = s.pos >= 0 ? (s.order[s.pos] ?? null) : null;
  if (on) {
    const order = shuffled(s.ids.length, cur, rng);
    return { ...s, shuffle: true, order, pos: cur === null ? -1 : 0 };
  }
  return { ...s, shuffle: false, order: identity(s.ids.length), pos: cur ?? -1 };
}

export const cycleRepeat = (r: RepeatMode): RepeatMode =>
  r === 'off' ? 'all' : r === 'all' ? 'one' : 'off';
