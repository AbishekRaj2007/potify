import { srflxAddress } from '../src/nearby/address';

describe('public address from a STUN candidate', () => {
  it('takes only the server-reflexive (public) address', () => {
    expect(
      srflxAddress(
        'candidate:842163049 1 udp 1677729535 203.0.113.7 54321 typ srflx raddr 10.0.2.15 rport 40000',
      ),
    ).toBe('203.0.113.7');
    expect(srflxAddress('candidate:1 1 udp 2122260223 10.0.2.15 40000 typ host')).toBeNull();
    expect(srflxAddress(undefined)).toBeNull();
  });
});
