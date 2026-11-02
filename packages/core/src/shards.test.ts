import { describe, expect, it } from 'vitest';
import { PUBLIC_MAX_SHARDS, PUBLIC_SHARD_CAP, decideShard, publicRoomId } from './shards';

describe('decideShard', () => {
  it('stays while there is room', () => {
    expect(decideShard({ shard: 0, peers: 5 })).toBe('stay');
    expect(decideShard({ shard: 0, peers: PUBLIC_SHARD_CAP - 1 })).toBe('stay'); // we would be the 24th
  });
  it('moves up when the shard is full', () => {
    expect(decideShard({ shard: 0, peers: PUBLIC_SHARD_CAP })).toBe('up');
    expect(decideShard({ shard: 3, peers: 40 })).toBe('up');
  });
  it('never goes past the last shard', () => {
    expect(decideShard({ shard: PUBLIC_MAX_SHARDS - 1, peers: 99 })).toBe('stay');
  });
  it('drops back to consolidate when nearly alone and the lower shard has room', () => {
    expect(decideShard({ shard: 2, peers: 1, below: 10 })).toBe('down');
    expect(decideShard({ shard: 2, peers: 1, below: PUBLIC_SHARD_CAP })).toBe('stay');
    expect(decideShard({ shard: 0, peers: 0 })).toBe('stay'); // nowhere lower
  });
});

describe('publicRoomId', () => {
  it('is stable and clamps nonsense', () => {
    expect(publicRoomId(3)).toBe('public:3');
    expect(publicRoomId(-5)).toBe('public:0');
    expect(publicRoomId(2.9)).toBe('public:2');
  });
});

describe('sequential arrivals', () => {
  it('fills shards in order and never exceeds the cap', () => {
    const size: number[] = [];
    for (let i = 0; i < 200; i++) {
      let shard = 0;
      while (decideShard({ shard, peers: size[shard] ?? 0 }) === 'up') shard++;
      size[shard] = (size[shard] ?? 0) + 1;
    }
    expect(Math.max(...size)).toBeLessThanOrEqual(PUBLIC_SHARD_CAP);
    expect(size.length).toBe(Math.ceil(200 / PUBLIC_SHARD_CAP));
  });
});
