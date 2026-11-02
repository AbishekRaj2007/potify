import { PUBLIC_SHARD_CAP, decideShard, publicRoomId } from './shards';

/** What the coordinator needs from a joined room; the browser supplies a Trystero-backed one, tests a fake. */
export interface JoinedRoom {
  /** How many OTHER peers are connected right now. */
  peerCount(): number;
  leave(): void;
}

export interface PublicSwarmDeps {
  join(roomName: string): Promise<JoinedRoom>;
  /** Injectable timer so the logic is testable without real time. Returns a cancel function. */
  schedule?: (fn: () => void, ms: number) => () => void;
  /** A shard needs a few seconds before its peers have connected; only then is its size meaningful. */
  settleMs?: number;
  /** After settling, how often to look again (people come and go; shards should consolidate). */
  recheckMs?: number;
  cap?: number;
  onChange?: (s: { shard: number; peers: number }) => void;
  onError?: (e: unknown) => void;
}

const realSchedule = (fn: () => void, ms: number) => {
  const t = setTimeout(fn, ms);
  return () => clearTimeout(t);
};

/**
 * Keeps this device in one public room, moving between numbered shards by `decideShard`. Entirely automatic:
 * start() joins shard 0; if it is full the device walks up to the next shard, and drifts back down when shards empty.
 */
export class PublicSwarm {
  private room: JoinedRoom | null = null;
  private shardNo = -1;
  private cancel: (() => void) | null = null;
  private stopped = true;
  private moving = false;
  /** Last head-count seen per shard (used to avoid dropping into a shard that was full). */
  private seen = new Map<number, number>();

  constructor(private readonly deps: PublicSwarmDeps) {}

  get shard(): number {
    return this.shardNo;
  }
  get peers(): number {
    return this.room?.peerCount() ?? 0;
  }

  async start(): Promise<void> {
    if (!this.stopped) return;
    this.stopped = false;
    await this.enter(0);
  }

  stop(): void {
    this.stopped = true;
    this.cancel?.();
    this.cancel = null;
    this.room?.leave();
    this.room = null;
    this.shardNo = -1;
  }

  private async enter(shard: number): Promise<void> {
    if (this.stopped || this.moving) return;
    this.moving = true;
    try {
      this.room?.leave();
      this.room = null;
      this.room = await this.deps.join(publicRoomId(shard));
      this.shardNo = shard;
      if (this.stopped) return this.stop();
      this.deps.onChange?.({ shard, peers: this.room.peerCount() });
    } catch (e) {
      this.deps.onError?.(e);
    } finally {
      this.moving = false;
    }
    this.scheduleCheck(this.deps.settleMs ?? 6000);
  }

  private scheduleCheck(ms: number): void {
    this.cancel?.();
    if (this.stopped) return;
    this.cancel = (this.deps.schedule ?? realSchedule)(() => void this.check(), ms);
  }

  private async check(): Promise<void> {
    if (this.stopped || !this.room) return;
    const peers = this.room.peerCount();
    this.seen.set(this.shardNo, peers + 1);
    this.deps.onChange?.({ shard: this.shardNo, peers });
    const move = decideShard(
      { shard: this.shardNo, peers, below: this.seen.get(this.shardNo - 1) },
      this.deps.cap ?? PUBLIC_SHARD_CAP,
    );
    if (move === 'up') return this.enter(this.shardNo + 1);
    if (move === 'down') return this.enter(this.shardNo - 1);
    this.scheduleCheck(this.deps.recheckMs ?? 60_000);
  }
}
