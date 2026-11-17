import { create } from 'zustand';
import type { CatalogTrack, recommend } from '@swarmplay/core';
import { kv } from '../storage/kv';

/**
 * What this person did while listening, kept only on this phone (the web keeps the same three records in
 * IndexedDB): hearts, counted plays (~30 s of real audio) and skips / "Not interested". Home's suggestions are
 * computed from them by core's recommender; nothing is sent anywhere.
 */
export interface LikedSong {
  at: number;
  /** A snapshot, so liked songs still list when no catalog has them any more. */
  track: CatalogTrack;
}
interface Event {
  at: number;
  infohash: string;
  artist: string;
  album?: string | null;
}
interface FeedbackEvent extends Event {
  kind: 'skip' | 'hide';
}

/** Enough history for good suggestions, small enough that storage never grows without bound. */
const MAX_EVENTS = 2000;
const KEYS = { likes: 'taste:likes', plays: 'taste:plays', feedback: 'taste:feedback' } as const;

interface TasteState {
  ready: boolean;
  likes: Record<string, LikedSong>;
  plays: Event[];
  feedback: FeedbackEvent[];
  load(): Promise<void>;
  toggleLike(t: CatalogTrack): void;
  logPlay(t: CatalogTrack): void;
  logFeedback(t: CatalogTrack, kind: 'skip' | 'hide'): void;
  /** Forget plays and skips (hearts stay: they are a list the person keeps on purpose), like the web's reset. */
  resetHistory(): void;
}

const readJson = async <T>(key: string, fallback: T): Promise<T> => {
  try {
    const raw = await kv.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback; // unreadable history counts as empty
  }
};
const save = (key: string, value: unknown) =>
  void kv.setItem(key, JSON.stringify(value)).catch(() => undefined);
const event = (t: CatalogTrack): Event => ({
  at: Date.now(),
  infohash: t.infohash,
  artist: t.artist,
  album: t.album ?? null,
});

export const useTaste = create<TasteState>((set, get) => ({
  ready: false,
  likes: {},
  plays: [],
  feedback: [],
  async load() {
    if (get().ready) return;
    const [likes, plays, feedback] = await Promise.all([
      readJson<Record<string, LikedSong>>(KEYS.likes, {}),
      readJson<Event[]>(KEYS.plays, []),
      readJson<FeedbackEvent[]>(KEYS.feedback, []),
    ]);
    set({ likes, plays, feedback, ready: true });
  },
  toggleLike(t) {
    const { [t.infohash]: had, ...rest } = get().likes;
    const likes = had ? rest : { ...rest, [t.infohash]: { at: Date.now(), track: t } };
    set({ likes });
    save(KEYS.likes, likes);
  },
  logPlay(t) {
    const plays = [...get().plays, event(t)].slice(-MAX_EVENTS);
    set({ plays });
    save(KEYS.plays, plays);
  },
  logFeedback(t, kind) {
    const feedback = [...get().feedback, { ...event(t), kind }].slice(-MAX_EVENTS);
    set({ feedback });
    save(KEYS.feedback, feedback);
  },
  resetHistory() {
    set({ plays: [], feedback: [] });
    save(KEYS.plays, []);
    save(KEYS.feedback, []);
  },
}));

/** The recommender's input (the web's toSignals). */
export function toSignals(s: Pick<TasteState, 'likes' | 'plays' | 'feedback'>): recommend.Signal[] {
  return [
    ...s.plays.map((p) => ({ kind: 'play' as const, ...p })),
    ...s.feedback.map((f) => ({
      kind: f.kind,
      at: f.at,
      infohash: f.infohash,
      artist: f.artist,
      album: f.album,
    })),
    ...Object.values(s.likes).map((l) => ({
      kind: 'like' as const,
      at: l.at,
      infohash: l.track.infohash,
      artist: l.track.artist,
      album: l.track.album ?? null,
    })),
  ];
}

/** Songs played most recently first, without repeats (Home's "Recently played" and the welcome check). */
export function recentlyPlayed(plays: readonly Event[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = plays.length - 1; i >= 0; i--) {
    const h = plays[i]?.infohash;
    if (h && !seen.has(h)) {
      seen.add(h);
      out.push(h);
    }
  }
  return out;
}
