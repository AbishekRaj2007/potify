import { describe, expect, it } from 'vitest';
import { LobbyNode } from './lobby';
import { RTC_MAX_FILE_BYTES, RtcWire, lobbyRoomId, songRoomId } from './rtc';

describe('room names', () => {
  it('are stable, case-insensitive for songs, and namespaced', () => {
    expect(songRoomId('ABCDEF')).toBe(songRoomId('abcdef'));
    expect(songRoomId('ab')).not.toBe(lobbyRoomId('ab'));
  });
  it('caps file size', () => expect(RTC_MAX_FILE_BYTES).toBeGreaterThan(10 * 1024 * 1024));
});

describe('RtcWire + LobbyNode', () => {
  it('two nodes joined by RtcWires exchange catalogs and report peers', () => {
    const got: unknown[] = [];
    const peersA: number[] = [];
    const a = new LobbyNode({
      getManifests: () => [{ name: 'from-a' }],
      onManifest: () => undefined,
      onPeersChanged: (n) => peersA.push(n),
    });
    const b = new LobbyNode({
      getManifests: () => [],
      onManifest: (m) => got.push(m),
    });
    // Each wire's send() lands on the other wire's receive(), like two ends of a data channel.
    const wa: RtcWire = new RtcWire((d) => wb.receive(d));
    const wb: RtcWire = new RtcWire((d) => wa.receive(d));
    b.attach(wb);
    a.attach(wa);
    expect(got).toEqual([{ name: 'from-a' }]);
    expect(a.peerCount).toBe(1);
    wa.close();
    expect(a.peerCount).toBe(0);
    expect(peersA).toEqual([1, 0]);
  });
});
