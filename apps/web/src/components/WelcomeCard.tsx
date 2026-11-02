'use client';
import { useEffect, useState } from 'react';
import { useLobby } from '@/lib/lobby/lobby';
import { usePublicSwarm } from '@/lib/lobby/public-swarm';
import { useLocalLibrary } from '@/lib/music/local-library';
import { idbGet, idbPut } from '@/lib/p2p/idb';
import { FolderPicker } from './FolderPicker';

/**
 * First visit: add your music (or skip), then choose whether to join the nearby lobby and the public swarm. All are
 * choices, not defaults: the folder stays private, and joining tells public relays/trackers (via a hash) about you.
 */
/** A cookie mirror of "welcome done", so the SERVER can leave the card out (or render it) and the page never shifts. */
const WELCOME_COOKIE = 'swarmplay_welcome';
const markDone = () => {
  document.cookie = `${WELCOME_COOKIE}=1; path=/; max-age=31536000; samesite=lax`;
};

export function WelcomeCard({ initialVisible = false }: { initialVisible?: boolean }) {
  const [step, setStep] = useState<'hidden' | 'music' | 'lobby' | 'public' | 'done'>(
    initialVisible ? 'music' : 'hidden',
  );
  const [count, setCount] = useState(0);
  const lobby = useLobby();
  const publicSwarm = usePublicSwarm();
  const tracks = useLocalLibrary((s) => s.tracks.length);

  useEffect(() => {
    // People who finished the welcome before the cookie existed: remember it there too and hide the card.
    void idbGet<boolean>('settings', 'welcomeDone').then(
      (done) => {
        if (done) {
          markDone();
          setStep('hidden');
        }
      },
      () => undefined,
    );
  }, []);

  const finish = () => {
    void idbPut('settings', 'welcomeDone', true).catch(() => undefined);
    markDone();
    setStep('hidden');
  };

  if (step === 'hidden') return null;
  return (
    <section
      aria-label="Welcome"
      className="mb-6 space-y-3 rounded-lg p-6 shadow-xl shadow-black/30"
      style={{ background: 'linear-gradient(135deg, #5b3a9b 0%, #2a1f45 55%, #181818 100%)' }}
    >
      {step === 'music' ? (
        <>
          <h2 className="text-2xl font-extrabold tracking-tight">Welcome. Add your music?</h2>
          <p className="max-w-2xl text-sm text-white/80">
            Pick a folder of music on this device to listen to it here. It stays{' '}
            <strong>private</strong>: nothing is uploaded or shared unless you choose to share songs
            later.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <FolderPicker
              onDone={(n) => {
                setCount(n);
                setStep('lobby');
              }}
            />
            <button className="btn" onClick={() => setStep('lobby')}>
              Skip for now
            </button>
          </div>
        </>
      ) : null}
      {step === 'lobby' ? (
        <>
          <h2 className="text-2xl font-extrabold tracking-tight">Join the nearby lobby?</h2>
          <p className="max-w-2xl text-sm text-white/80">
            {count || tracks ? `Your ${count || tracks} songs stay private either way. ` : ''}
            People on the same wifi who join can share songs and see what others share. Joining
            tells a public server (through a hash) which network you are on. You can leave any time
            on the Nearby page.
          </p>
          <div className="flex flex-wrap gap-3">
            <button
              className="btn btn-primary"
              onClick={() => {
                void lobby.start();
                setStep('public');
              }}
            >
              Yes, join nearby
            </button>
            <button className="btn" onClick={() => setStep('public')}>
              Not now
            </button>
          </div>
        </>
      ) : null}
      {step === 'public' ? (
        <>
          <h2 className="text-2xl font-extrabold tracking-tight">Join the public swarm?</h2>
          <p className="max-w-2xl text-sm text-white/80">
            Anyone who joins, anywhere, is placed in a room automatically, and you see the songs
            people choose to share publicly. They are <strong>unverified</strong>: they carry a
            license and a source, but nobody has checked them. Other members can see your IP address
            (that is how peer-to-peer works). Your own folder stays private. Leave any time on the
            Nearby page.
          </p>
          <div className="flex flex-wrap gap-3">
            <button
              className="btn btn-primary"
              onClick={() => {
                void publicSwarm.start();
                setStep('done');
              }}
            >
              Yes, join the public swarm
            </button>
            <button
              className="btn"
              onClick={() => (lobby.status === 'off' ? finish() : setStep('done'))}
            >
              No thanks
            </button>
          </div>
        </>
      ) : null}
      {step === 'done' ? (
        <>
          <h2 className="text-2xl font-extrabold tracking-tight">You are set</h2>
          <p className="max-w-2xl text-sm text-white/80">
            {tracks ? 'Your songs are on the “My music” page. ' : ''}Songs people share appear on
            the Nearby page.
          </p>
          <p
            role={lobby.status === 'error' ? 'alert' : 'status'}
            data-testid="welcome-lobby"
            className={`text-sm ${lobby.status === 'on' ? 'text-good' : lobby.status === 'error' ? 'text-bad' : 'text-muted'}`}
          >
            {lobby.status === 'on'
              ? `You joined the lobby · ${lobby.peers} other device${lobby.peers === 1 ? '' : 's'} connected`
              : lobby.status === 'error'
                ? lobby.error
                : 'Joining the lobby…'}
          </p>
          {publicSwarm.status !== 'off' ? (
            <p
              role={publicSwarm.status === 'error' ? 'alert' : 'status'}
              data-testid="welcome-public"
              className={`text-sm ${publicSwarm.status === 'on' ? 'text-good' : publicSwarm.status === 'error' ? 'text-bad' : 'text-muted'}`}
            >
              {publicSwarm.status === 'on'
                ? `You joined the public swarm · room ${publicSwarm.shard} · ${publicSwarm.peers} other device${publicSwarm.peers === 1 ? '' : 's'} here`
                : publicSwarm.status === 'error'
                  ? publicSwarm.error
                  : 'Joining the public swarm…'}
            </p>
          ) : null}
          <button className="btn" onClick={finish}>
            Got it
          </button>
        </>
      ) : null}
    </section>
  );
}
