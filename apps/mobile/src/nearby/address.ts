import { RTCPeerConnection } from 'react-native-webrtc';

const STUN = [{ urls: ['stun:stun.l.google.com:19302', 'stun:global.stun.twilio.com:3478'] }];

/**
 * This network's PUBLIC IPv4 address (the web's lib/lobby/address.ts): devices on the same router share it, which is
 * how they end up in the same lobby room. STUN first (the same trick WebRTC uses to connect); if UDP is blocked, a
 * public HTTPS service. Only a hash of it is ever used as the room name. Null when it can't be told.
 */
export async function getPublicIPv4(timeoutMs = 6000): Promise<string | null> {
  return (await viaStun(timeoutMs)) ?? (await viaHttps());
}

/** "candidate:… 1 udp 1686052607 203.0.113.7 54321 typ srflx …" -> the server-reflexive address is the public one. */
export function srflxAddress(candidate: string | undefined): string | null {
  if (!candidate || !/ typ srflx /.test(candidate)) return null;
  return /(\d{1,3}(?:\.\d{1,3}){3}) \d+ typ srflx/.exec(candidate)?.[1] ?? null;
}

async function viaStun(timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    let pc: RTCPeerConnection | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const done = (ip: string | null) => {
      if (timer) clearTimeout(timer);
      timer = null;
      pc?.close();
      pc = null;
      resolve(ip);
    };
    try {
      pc = new RTCPeerConnection({ iceServers: STUN });
      timer = setTimeout(() => done(null), timeoutMs);
      pc.createDataChannel('probe');
      pc.addEventListener('icecandidate', (e) => {
        const ip = srflxAddress(e.candidate?.candidate);
        if (ip) done(ip);
      });
      void pc
        .createOffer({})
        .then((o) => pc?.setLocalDescription(o))
        .catch(() => done(null));
    } catch {
      done(null);
    }
  });
}

async function viaHttps(): Promise<string | null> {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 5000);
    const res = await fetch('https://api.ipify.org?format=json', { signal: ctl.signal });
    clearTimeout(t);
    const j = (await res.json()) as { ip?: unknown };
    return typeof j.ip === 'string' && /^\d{1,3}(\.\d{1,3}){3}$/.test(j.ip) ? j.ip : null;
  } catch {
    return null;
  }
}
