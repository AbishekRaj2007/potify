'use client';
import { useEffect, useRef, useState } from 'react';
import { canPickFolder, useLocalLibrary } from '@/lib/music/local-library';

/**
 * Choose a music folder. Chrome/Edge use the native folder picker (and can remember the folder); every other browser
 * uses a standard folder input (the list lasts for this visit). Files are read in place and never uploaded.
 */
export function FolderPicker({
  onDone,
  label = 'Choose music folder',
  primary = true,
}: {
  onDone?: (count: number) => void;
  label?: string;
  primary?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const scanning = useLocalLibrary((s) => s.scanning);
  const [msg, setMsg] = useState('');
  // Known only in the browser: set after mount so the server-rendered HTML matches the first client render.
  const [native, setNative] = useState(false);
  useEffect(() => setNative(canPickFolder()), []);

  async function pickNative() {
    setMsg('');
    const n = await useLocalLibrary.getState().pickFolder();
    setMsg(n ? `Found ${n} song${n === 1 ? '' : 's'}.` : 'No songs were added.');
    if (n) onDone?.(n);
  }

  async function fromInput(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    if (files.length === 0) return;
    const n = await useLocalLibrary.getState().addFiles(files);
    setMsg(n ? `Found ${n} song${n === 1 ? '' : 's'}.` : 'No audio files in that folder.');
    if (n) onDone?.(n);
    e.target.value = '';
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        <button
          className={`btn ${primary ? 'btn-primary' : ''}`}
          disabled={scanning}
          onClick={() => (native ? void pickNative() : input.current?.click())}
        >
          {scanning ? 'Reading your music…' : label}
        </button>
        {native ? (
          <button
            className="text-muted hover:text-fg text-xs underline"
            onClick={() => input.current?.click()}
          >
            Picker not working? Use compatibility mode
          </button>
        ) : null}
      </div>
      {/* Standard folder input: the fallback everywhere, and what automated tests drive. */}
      <input
        ref={input}
        data-testid="folder-input"
        type="file"
        multiple
        className="sr-only"
        aria-label="Choose a music folder (compatibility)"
        onChange={fromInput}
        {...({ webkitdirectory: '' } as object)}
      />
      {msg ? (
        <p role="status" className="text-sm">
          {msg}
        </p>
      ) : null}
    </div>
  );
}
