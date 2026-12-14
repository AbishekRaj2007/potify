'use client';
import { useState } from 'react';
import { usePublisher } from '@/lib/publisher/store';
import { Msg, Section, type Messages, type Say } from './parts';

/** Step 1: create the channel's signing key, or import an existing one; offer a backup download. */
export function KeySection({ msg, say }: { msg: Messages; say: Say }) {
  const p = usePublisher();
  const [keyJson, setKeyJson] = useState('');
  return (
    <Section title="1. Your channel key">
      {p.keys ? (
        <>
          <p className="text-muted text-xs">
            Listeners trust this public key. Share it with the address of your catalog.
          </p>
          <p
            className="bg-surface-2 rounded-md p-2 font-mono text-xs break-all"
            data-testid="public-key"
          >
            {p.keys.publicKey}
          </p>
          <button
            className="btn"
            onClick={() => {
              const url = URL.createObjectURL(
                new Blob([JSON.stringify(p.keys, null, 2)], { type: 'application/json' }),
              );
              const a = document.createElement('a');
              a.href = url;
              a.download = 'channel.key.json';
              a.click();
              URL.revokeObjectURL(url);
            }}
          >
            Download key backup
          </button>
          <p className="text-warn text-xs">
            The key is stored only in this browser. Back it up and keep the file private: if it is
            lost, listeners must subscribe to a new key; if it leaks, anyone can publish as you.
          </p>
        </>
      ) : (
        <div className="space-y-3">
          <button className="btn btn-primary" onClick={() => void p.createKeys()}>
            Create a new key
          </button>
          <p className="text-muted text-xs">
            Or continue an existing channel: paste the contents of its <code>channel.key.json</code>
            .
          </p>
          <textarea
            className="input font-mono"
            rows={3}
            value={keyJson}
            onChange={(e) => setKeyJson(e.target.value)}
            placeholder='{"publicKey":"…","privateKey":"…"}'
          />
          <button
            className="btn"
            disabled={!keyJson.trim()}
            onClick={() =>
              void p.importKeys(keyJson).then((r) => say('key', r.ok, r.message ?? 'Key imported.'))
            }
          >
            Use this key
          </button>
          <Msg m={msg.key ?? null} />
        </div>
      )}
    </Section>
  );
}
