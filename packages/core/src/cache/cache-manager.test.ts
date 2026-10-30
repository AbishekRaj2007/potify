import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { CacheManager, MemoryCacheStorage } from './cache-manager';
import { INCOMPLETE_PURGE_MS, type Pool } from '../types';

const MB = 1024 * 1024;
const h = (n: number) => n.toString(16).padStart(40, '0');

function make(opts: { cap?: number; donated?: number; policy?: 'lru' | 'scored' } = {}) {
  let t = 1_000_000;
  const storage = new MemoryCacheStorage();
  const cm = new CacheManager({
    storage,
    capBytes: opts.cap ?? 100 * MB,
    donatedCapBytes: opts.donated ?? 0,
    policy: opts.policy ?? 'lru',
    now: () => t,
  });
  return { cm, storage, advance: (ms: number) => (t += ms), clock: () => t };
}

describe('CacheManager basics', () => {
  it('reserves, completes and reports usage', async () => {
    const { cm } = make();
    expect((await cm.reserve(h(1), 10 * MB, 'hot')).ok).toBe(true);
    expect(cm.has(h(1))).toBe(false); // incomplete: not playable from cache
    await cm.markComplete(h(1));
    expect(cm.has(h(1))).toBe(true);
    expect(cm.usageBytes).toBe(10 * MB);
  });

  it('evicts least recently played hot track to make room (LRU)', async () => {
    const { cm, advance } = make({ cap: 30 * MB });
    for (const n of [1, 2, 3]) {
      await cm.reserve(h(n), 10 * MB, 'hot');
      await cm.markComplete(h(n));
      advance(1000);
    }
    await cm.recordPlay(h(1)); // 1 becomes most recent
    const r = await cm.reserve(h(4), 10 * MB, 'hot');
    expect(r).toEqual({ ok: true, value: { evicted: [h(2)] } });
  });

  it('never evicts pinned; reports does-not-fit and changes nothing', async () => {
    const { cm } = make({ cap: 20 * MB });
    await cm.reserve(h(1), 10 * MB, 'pinned');
    await cm.reserve(h(2), 10 * MB, 'hot');
    await cm.markComplete(h(2));
    const r = await cm.reserve(h(3), 15 * MB, 'hot');
    expect(r).toEqual({ ok: false, error: 'does-not-fit' });
    expect(cm.get(h(2))).toBeDefined(); // not evicted by a failed reserve
    expect(cm.get(h(1))?.pool).toBe('pinned');
  });

  it('protects playing/next tracks', async () => {
    const { cm } = make({ cap: 20 * MB });
    await cm.reserve(h(1), 10 * MB, 'hot');
    await cm.reserve(h(2), 10 * MB, 'hot');
    await cm.setProtected([h(1)]);
    const r = await cm.reserve(h(3), 10 * MB, 'hot');
    expect(r).toEqual({ ok: true, value: { evicted: [h(2)] } });
    expect(cm.get(h(1))).toBeDefined();
  });

  it('acceptance: cap 100 MB with 300 MB cached evicts down to <= 100 MB, never touching pinned', async () => {
    const { cm } = make({ cap: 400 * MB });
    for (let i = 0; i < 30; i++) {
      await cm.reserve(h(i), 10 * MB, i < 5 ? 'pinned' : 'hot');
      await cm.markComplete(h(i));
    }
    expect(cm.usageBytes).toBe(300 * MB);
    const r = await cm.setCap(100 * MB);
    expect(r.ok).toBe(true);
    expect(cm.usageBytes).toBeLessThanOrEqual(100 * MB);
    for (let i = 0; i < 5; i++) expect(cm.get(h(i))?.pool).toBe('pinned');
  });

  it('refuses a cap below pinned bytes instead of evicting pinned', async () => {
    const { cm } = make({ cap: 100 * MB });
    await cm.reserve(h(1), 60 * MB, 'pinned');
    expect(await cm.setCap(50 * MB)).toEqual({ ok: false, error: 'pinned-exceeds-cap' });
    expect(cm.capBytes).toBe(100 * MB);
  });

  it('donated pool: own budget, never evicts user tracks', async () => {
    const { cm } = make({ cap: 100 * MB, donated: 20 * MB });
    await cm.reserve(h(1), 90 * MB, 'hot');
    await cm.markComplete(h(1));
    expect((await cm.reserve(h(2), 20 * MB, 'donated')).ok).toBe(false); // total cap would be exceeded
    expect(cm.get(h(1))).toBeDefined();
    await cm.remove(h(1));
    expect((await cm.reserve(h(2), 15 * MB, 'donated')).ok).toBe(true);
    expect(await cm.reserve(h(3), 15 * MB, 'donated')).toMatchObject({ ok: true }); // evicts h(2) within budget
    expect(cm.poolUsage('donated')).toBeLessThanOrEqual(20 * MB);
  });

  it('purges incomplete downloads older than 24h but keeps complete ones', async () => {
    const { cm, advance } = make();
    await cm.reserve(h(1), MB, 'hot');
    await cm.reserve(h(2), MB, 'hot');
    await cm.markComplete(h(2));
    advance(INCOMPLETE_PURGE_MS + 1);
    expect(await cm.purgeStale()).toEqual([h(1)]);
    expect(cm.get(h(2))).toBeDefined();
  });

  it('unpin turns a pinned track into hot so it can age out', async () => {
    const { cm } = make();
    await cm.reserve(h(1), MB, 'pinned');
    await cm.unpin(h(1));
    expect(cm.get(h(1))?.pool).toBe('hot');
  });

  it('survives a reload: init() restores the index from storage', async () => {
    const { cm, storage } = make();
    await cm.reserve(h(1), MB, 'pinned');
    await cm.markComplete(h(1));
    const cm2 = new CacheManager({ storage, capBytes: 100 * MB });
    await cm2.init();
    expect(cm2.has(h(1))).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// Property tests (CLAUDE.md: cache invariants MUST be property-tested)
// ---------------------------------------------------------------------------------------------

type Op =
  | { t: 'reserve'; id: number; size: number; pool: Pool }
  | { t: 'complete'; id: number }
  | { t: 'play'; id: number }
  | { t: 'pin'; id: number }
  | { t: 'unpin'; id: number }
  | { t: 'remove'; id: number }
  | { t: 'setCap'; cap: number; donated: number }
  | { t: 'protect'; ids: number[] }
  | { t: 'advance'; ms: number }
  | { t: 'purge' }
  | { t: 'clear' };

const idArb = fc.integer({ min: 0, max: 14 });
const opArb: fc.Arbitrary<Op> = fc.oneof(
  {
    weight: 6,
    arbitrary: fc.record({
      t: fc.constant('reserve' as const),
      id: idArb,
      size: fc.integer({ min: 0, max: 40 }),
      pool: fc.constantFrom<Pool>('pinned', 'hot', 'hot', 'donated'),
    }),
  },
  { weight: 3, arbitrary: fc.record({ t: fc.constant('complete' as const), id: idArb }) },
  { weight: 3, arbitrary: fc.record({ t: fc.constant('play' as const), id: idArb }) },
  { weight: 2, arbitrary: fc.record({ t: fc.constant('pin' as const), id: idArb }) },
  { weight: 2, arbitrary: fc.record({ t: fc.constant('unpin' as const), id: idArb }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('remove' as const), id: idArb }) },
  {
    weight: 2,
    arbitrary: fc.record({
      t: fc.constant('setCap' as const),
      cap: fc.integer({ min: 0, max: 150 }),
      donated: fc.integer({ min: 0, max: 60 }),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      t: fc.constant('protect' as const),
      ids: fc.array(idArb, { maxLength: 3 }),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      t: fc.constant('advance' as const),
      ms: fc.integer({ min: 0, max: 2 * INCOMPLETE_PURGE_MS }),
    }),
  },
  { weight: 1, arbitrary: fc.constant({ t: 'purge' as const }) },
  { weight: 1, arbitrary: fc.constant({ t: 'clear' as const }) },
);

describe('CacheManager invariants (property tests)', () => {
  for (const policy of ['lru', 'scored'] as const) {
    it(`usage <= cap, pinned/protected never evicted, donated <= budget [${policy}] over 10k sequences`, async () => {
      await fc.assert(
        fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 40 }), async (ops) => {
          const { cm, advance } = make({ cap: 100 * MB, donated: 30 * MB, policy });
          let protectedSet = new Set<string>();
          for (const op of ops) {
            const before = cm.list();
            const pinnedBefore = before.filter((x) => x.pool === 'pinned').map((x) => x.infohash);
            const protectedBefore = before
              .filter((x) => protectedSet.has(x.infohash))
              .map((x) => x.infohash);
            switch (op.t) {
              case 'reserve':
                await cm.reserve(h(op.id), op.size * MB, op.pool);
                break;
              case 'complete':
                await cm.markComplete(h(op.id));
                break;
              case 'play':
                await cm.recordPlay(h(op.id));
                break;
              case 'pin':
                await cm.pin(h(op.id));
                break;
              case 'unpin':
                await cm.unpin(h(op.id));
                break;
              case 'remove':
                await cm.remove(h(op.id));
                break;
              case 'setCap':
                await cm.setCap(op.cap * MB, op.donated * MB);
                break;
              case 'protect':
                protectedSet = new Set(op.ids.map(h));
                await cm.setProtected(protectedSet);
                break;
              case 'advance':
                advance(op.ms);
                break;
              case 'purge':
                await cm.purgeStale();
                break;
              case 'clear':
                await cm.clearCache();
                break;
            }
            // Invariant 1: usage never exceeds the cap.
            expect(cm.usageBytes).toBeLessThanOrEqual(cm.capBytes);
            // Invariant 2: pinned tracks only disappear through an explicit remove / unpin.
            if (op.t !== 'remove' && op.t !== 'unpin') {
              for (const p of pinnedBefore) expect(cm.get(p)?.pool).toBe('pinned');
            }
            // Invariant 3: protected tracks are never evicted by capacity pressure or stale purge.
            if (op.t !== 'remove') {
              for (const p of protectedBefore) expect(cm.get(p)).toBeDefined();
            }
            // Invariant 4: donated pool respects its own sub-budget.
            expect(cm.poolUsage('donated')).toBeLessThanOrEqual(cm.donatedBudgetBytes);
          }
        }),
        { numRuns: 10_000 },
      );
    }, 120_000);
  }

  it('concurrent operations cannot interleave and break usage <= cap', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.tuple(idArb, fc.integer({ min: 1, max: 40 })), { minLength: 1, maxLength: 30 }),
        async (reqs) => {
          const { cm } = make({ cap: 100 * MB });
          await Promise.all(reqs.map(([id, size]) => cm.reserve(h(id), size * MB, 'hot')));
          expect(cm.usageBytes).toBeLessThanOrEqual(100 * MB);
        },
      ),
      { numRuns: 500 },
    );
  });
});
