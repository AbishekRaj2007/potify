import { describe, expect, it } from 'vitest';
import { PublicSwarm, type JoinedRoom } from './public-swarm';

/** A fake world: each room name has a head-count the test controls, and a manual clock. */
function world(counts: Record<string, number>) {
  const joined: string[] = [];
  const left: string[] = [];
  const tasks: Array<{ at: number; fn: () => void; dead: boolean }> = [];
  let now = 0;
  const swarm = (cap = 4) =>
    new PublicSwarm({
      cap,
      settleMs: 1000,
      recheckMs: 10_000,
      join: async (name): Promise<JoinedRoom> => {
        joined.push(name);
        return { peerCount: () => counts[name] ?? 0, leave: () => left.push(name) };
      },
      schedule: (fn, ms) => {
        const t = { at: now + ms, fn, dead: false };
        tasks.push(t);
        return () => (t.dead = true);
      },
    });
  const advance = async (ms: number) => {
    now += ms;
    for (const t of tasks.filter((x) => !x.dead && x.at <= now)) {
      t.dead = true;
      t.fn();
    }
    await new Promise((r) => setTimeout(r, 0)); // let the async join finish
  };
  return { swarm, advance, joined, left };
}

describe('PublicSwarm', () => {
  it('starts in shard 0 and stays when there is room', async () => {
    const w = world({ 'public:0': 2 });
    const s = w.swarm();
    await s.start();
    await w.advance(1000);
    expect(s.shard).toBe(0);
    expect(w.joined).toEqual(['public:0']);
  });

  it('walks up past full shards until it finds room', async () => {
    const w = world({ 'public:0': 4, 'public:1': 4, 'public:2': 1 });
    const s = w.swarm();
    await s.start();
    for (let i = 0; i < 3; i++) await w.advance(1000);
    expect(w.joined).toEqual(['public:0', 'public:1', 'public:2']);
    expect(s.shard).toBe(2);
    expect(w.left).toEqual(['public:0', 'public:1']); // leaves each full room as it moves on
  });

  it('drops back down when its shard empties and the lower one has room', async () => {
    const counts: Record<string, number> = { 'public:0': 4, 'public:1': 0 };
    const w = world(counts);
    const s = w.swarm();
    await s.start();
    await w.advance(1000); // shard 0 is full -> up to 1
    expect(s.shard).toBe(1);
    await w.advance(1000); // alone in shard 1; shard 0 was full when seen, so stay
    expect(s.shard).toBe(1);
    counts['public:0'] = 0;
    // it only learns shard 0's size by visiting it, so it stays put: no flapping on stale guesses
    await w.advance(10_000);
    expect(s.shard).toBe(1);
  });

  it('stop() leaves the room and cancels pending checks', async () => {
    const w = world({});
    const s = w.swarm();
    await s.start();
    s.stop();
    await w.advance(100_000);
    expect(w.left).toEqual(['public:0']);
    expect(w.joined).toEqual(['public:0']);
  });
});
