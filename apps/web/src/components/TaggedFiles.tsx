'use client';
import type { TaggedFile } from '@/lib/music/tagged-files';
import type { FileDetails } from '@/lib/music/tags';

/**
 * File picker for adding songs. Title, artist and album are read from the files' own tags, so the only thing left to
 * type is what the files cannot say (license and source). The rows stay editable for the odd wrong tag.
 */
export function TaggedFiles({
  id,
  items,
  onPick,
  onEdit,
}: {
  id: string;
  items: TaggedFile[];
  onPick: (files: FileList | null) => void;
  onEdit: (i: number, patch: Partial<FileDetails>) => void;
}) {
  const one = items.length === 1;
  return (
    <div className="space-y-3">
      <label className="block text-sm">
        Audio files (MP3, M4A, WAV, FLAC, OGG or WebM, up to 100 MB each). Pick several at once.
        <input
          id={id}
          type="file"
          multiple
          accept="audio/*,.m4a,.mp3,.wav,.flac,.ogg,.opus,.webm"
          className="input mt-1"
          onChange={(e) => onPick(e.target.files)}
          required
        />
      </label>
      {items.length > 0 ? (
        <div className="space-y-2">
          <p className="text-muted text-xs">
            Details were read from the {one ? 'file' : 'files'}. Fix anything that is wrong.
          </p>
          <ul className="divide-border divide-y rounded-lg border border-[var(--color-border)]">
            {items.map((it, i) => (
              <li
                key={`${it.file.name}-${it.file.size}-${i}`}
                className="grid gap-2 p-2 sm:grid-cols-3"
              >
                <input
                  className="input"
                  value={it.title}
                  aria-label={one ? 'Title' : `Title of ${it.file.name}`}
                  maxLength={200}
                  required
                  onChange={(e) => onEdit(i, { title: e.target.value })}
                />
                <input
                  className="input"
                  value={it.artist}
                  aria-label={one ? 'Artist' : `Artist of ${it.file.name}`}
                  maxLength={200}
                  required
                  onChange={(e) => onEdit(i, { artist: e.target.value })}
                />
                <input
                  className="input"
                  value={it.album ?? ''}
                  aria-label={one ? 'Album' : `Album of ${it.file.name}`}
                  placeholder="Album (optional)"
                  maxLength={200}
                  onChange={(e) => onEdit(i, { album: e.target.value })}
                />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
