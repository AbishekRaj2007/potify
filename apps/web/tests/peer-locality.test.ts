import { describe, expect, it } from 'vitest';
import { readLink } from '../src/lib/p2p/peer-locality';

/** An RTCPeerConnection that only answers getStats, with the given report entries. */
const pc = (entries: Array<Record<string, unknown>>) =>
  ({
    getStats: async () => new Map(entries.map((e) => [e.id as string, e])),
  }) as unknown as RTCPeerConnection;

const candidates = (local: string, remote: string) => [
  { id: 'L', type: 'local-candidate', candidateType: local, address: '192.0.2.1' },
  { id: 'R', type: 'remote-candidate', candidateType: remote, address: '198.51.100.7' },
];

describe('readLink', () => {
  it('follows the transport to its selected pair (Chrome)', async () => {
    const link = await readLink(
      pc([
        { id: 'T', type: 'transport', selectedCandidatePairId: 'P' },
        {
          id: 'P',
          type: 'candidate-pair',
          localCandidateId: 'L',
          remoteCandidateId: 'R',
          currentRoundTripTime: 0.0234,
        },
        ...candidates('host', 'host'),
      ]),
    );
    expect(link).toEqual({ path: 'lan', rttMs: 23 });
    expect(JSON.stringify(link)).not.toContain('192.0.2.1'); // no address leaves the stats
  });

  it('falls back to the nominated working pair (Firefox) and spots the relay', async () => {
    const link = await readLink(
      pc([
        {
          id: 'X',
          type: 'candidate-pair',
          state: 'failed',
          nominated: true,
          localCandidateId: 'L',
          remoteCandidateId: 'R',
        },
        {
          id: 'P',
          type: 'candidate-pair',
          state: 'succeeded',
          nominated: true,
          localCandidateId: 'L',
          remoteCandidateId: 'R',
        },
        ...candidates('relay', 'srflx'),
      ]),
    );
    expect(link).toEqual({ path: 'relay', rttMs: null });
  });

  it('is unknown before a pair is chosen', async () => {
    expect(await readLink(pc(candidates('host', 'host')))).toEqual({
      path: 'unknown',
      rttMs: null,
    });
  });
});
