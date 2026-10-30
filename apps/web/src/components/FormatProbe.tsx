'use client';
import { useEffect, useState } from 'react';

const TYPES: Array<[string, string]> = [
  ['AAC in M4A (canonical)', 'audio/mp4; codecs="mp4a.40.2"'],
  ['Opus in Ogg', 'audio/ogg; codecs="opus"'],
  ['Opus in WebM', 'audio/webm; codecs="opus"'],
  ['MP3', 'audio/mpeg'],
  ['FLAC', 'audio/flac'],
];

export function FormatProbe() {
  const [rows, setRows] = useState<Array<{ label: string; result: string }>>([]);
  useEffect(() => {
    const a = document.createElement('audio');
    setRows(TYPES.map(([label, type]) => ({ label, result: a.canPlayType(type) || 'no' })));
  }, []);
  return (
    <div className="card max-w-xl">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-muted text-left">
            <th className="pb-2">Format</th>
            <th className="pb-2">canPlayType</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label} className="border-border border-t">
              <td className="py-1.5">{r.label}</td>
              <td className={r.result === 'no' ? 'text-bad' : 'text-good'}>{r.result}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-muted mt-3 text-xs">
        {typeof navigator === 'undefined' ? '' : navigator.userAgent}
      </p>
    </div>
  );
}
