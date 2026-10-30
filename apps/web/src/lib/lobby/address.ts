'use client';

const STUN = [{ urls: ['stun:stun.l.google.com:19302', 'stun:global.stun.twilio.com:3478'] }];
/** Dev/test hook: pretend to be on a specific network (also lets two test browsers share one lobby offline). */
export const ADDRESS_OVERRIDE_KEY = 'swarmplay.lobbyAddress';

/**
 * Find this network's PUBLIC IPv4 address using a STUN server (the same trick WebRTC uses to connect). Devices on
 * the same router share one, which is how they end up in the same lobby. Returns null if it can't be determined
 * (blocked, offline, or an IPv6-only connection).
 */
export async function getPublicIPv4(timeoutMs = 6000): Promise<string | null> {
  try {
    const override = localStorage.getItem(ADDRESS_OVERRIDE_KEY);
    if (override) return override;
  } catch {
    // storage unavailable
  }
  if (typeof RTCPeerConnection === 'undefined') return null;
  return new Promise((resolve) => {
    const pc = new RTCPeerConnection({ iceServers: STUN });
    const done = (ip: string | null) => {
      clearTimeout(timer);
      pc.close();
      resolve(ip);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    pc.createDataChannel('probe');
    pc.onicecandidate = (e) => {
      // "candidate:… 1 udp 1686052607 203.0.113.7 54321 typ srflx …" -> the server-reflexive address is our public one.
      const c = e.candidate?.candidate;
      const m =
        c && / typ srflx /.test(c) ? /(\d{1,3}(?:\.\d{1,3}){3}) \d+ typ srflx/.exec(c) : null;
      if (m?.[1]) done(m[1]);
    };
    void pc
      .createOffer()
      .then((o) => pc.setLocalDescription(o))
      .catch(() => done(null));
  });
}
