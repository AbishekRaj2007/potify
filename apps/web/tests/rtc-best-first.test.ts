import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/env', () => ({ publicEnv: { nostrRelays: [] } }));
const { bestFirst } = await import('../src/lib/p2p/rtc');

/** A peer connection whose selected pair has the given candidate types and round-trip time. */
const pc = (local: string, remote: string, rttS?: number) =>
  ({
    getStats: async () =>
      new Map<string, Record<string, unknown>>([
        ['T', { type: 'transport', selectedCandidatePairId: 'P' }],
        [
          'P',
          {
            type: 'candidate-pair',
            localCandidateId: 'L',
            remoteCandidateId: 'R',
            currentRoundTripTime: rttS,
          },
        ],
        ['L', { type: 'local-candidate', candidateType: local }],
        ['R', { type: 'remote-candidate', candidateType: remote }],
      ]),
  }) as unknown as RTCPeerConnection;

describe('bestFirst (Nostr transport)', () => {
  it('asks the same-network peer first, then the nearest direct one, and relayed peers last', async () => {
    const room = {
      getPeers: () => ({
        relayed: pc('relay', 'srflx', 0.03),
        far: pc('srflx', 'srflx', 0.25),
        lan: pc('host', 'host', 0.004),
        near: pc('srflx', 'prflx', 0.04),
      }),
    };
    const ranked = await bestFirst(room, ['relayed', 'far', 'lan', 'near', 'gone']);
    expect(ranked.map((p) => p.id)).toEqual(['lan', 'near', 'far', 'gone', 'relayed']);
    expect(ranked[0]?.path).toBe('lan');
  });

  it('a peer whose stats fail is asked after the measured direct peers, but before relayed ones', async () => {
    const broken = {
      getStats: async () => {
        throw new Error('connection closed');
      },
    } as unknown as RTCPeerConnection;
    const room = {
      getPeers: () => ({
        relayed: pc('relay', 'relay', 0.01),
        broken,
        near: pc('srflx', 'srflx', 0.05),
      }),
    };
    const ranked = await bestFirst(room, ['relayed', 'broken', 'near']);
    expect(ranked).toEqual([
      { id: 'near', path: 'direct' },
      { id: 'broken', path: 'unknown' },
      { id: 'relayed', path: 'relay' },
    ]);
  });
});
