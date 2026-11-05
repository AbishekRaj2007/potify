/**
 * Recommendations are computed ON THIS DEVICE from signals the person created by listening. Nothing here is sent
 * anywhere, and there is no account or server model: a profile is rebuilt from the signals each time it is needed.
 */
export type SignalKind =
  | 'play' // a counted play (~30 s of real audio)
  | 'like' // the heart
  | 'skip' // moved on early
  | 'hide'; // "Not interested"

export interface Signal {
  kind: SignalKind;
  /** Milliseconds since the epoch. */
  at: number;
  /** The song (swarm identity). */
  infohash: string;
  artist: string;
  album?: string | null;
}

/** What the recommender needs to know about a song it could suggest. */
export interface Candidate {
  infohash: string;
  title: string;
  artist: string;
  album?: string | null;
  /** How many different people share it (from the catalog). */
  sharers?: number;
  /** Already on this device, so it starts instantly. */
  onDevice?: boolean;
}
