/**
 * The public swarm: everyone who opts in shares one logical lobby, split into numbered rooms ("shards") that the
 * code allocates by itself. A WebRTC mesh gets heavy past a few dozen peers, so a shard is capped and newcomers
 * move on to the next one. Song transfer does NOT depend on shards (song rooms are global), only catalog gossip does.
 */
export const PUBLIC_SHARD_CAP = 24;
/** How many shards we ever try; bounds the number of relay subscriptions a device could create. */
export const PUBLIC_MAX_SHARDS = 64;

export const publicRoomId = (shard: number): string => `public:${Math.max(0, Math.floor(shard))}`;

export type ShardMove = 'stay' | 'up' | 'down';

export interface ShardView {
  /** The shard we are in. */
  shard: number;
  /** How many OTHER peers we currently see in it (we are not counted). */
  peers: number;
  /** How many other peers the shard below us had when we last looked (unknown while we have never been there). */
  below?: number;
}

/**
 * Pure rule for where to be. Called after a shard has had time to settle (peers need seconds to appear).
 *  - full (we would be the 25th)        -> up
 *  - nearly empty and a lower shard exists that has room -> down, so shards consolidate as people leave
 *  - otherwise stay
 */
export function decideShard(v: ShardView, cap = PUBLIC_SHARD_CAP): ShardMove {
  if (v.peers + 1 > cap && v.shard + 1 < PUBLIC_MAX_SHARDS) return 'up';
  if (v.shard > 0 && v.peers < Math.floor(cap / 4) && (v.below ?? 0) + v.peers + 1 <= cap)
    return 'down';
  return 'stay';
}
