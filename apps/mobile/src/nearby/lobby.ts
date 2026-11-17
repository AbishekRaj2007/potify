import { useNearby } from '../state/nearby-store';

/** Joining the Nearby lobby arrives in the next commit (WebRTC + Nostr relays). */
export async function startLobby(): Promise<void> {
  useNearby.setState({ status: 'error', error: 'Nearby is not available in this build yet.' });
}
export async function stopLobby(): Promise<void> {
  useNearby.setState({ status: 'off', error: null });
}
export async function forgetPublisher(_publicKey: string, _block: boolean): Promise<void> {}
