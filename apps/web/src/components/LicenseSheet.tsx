'use client';
import { LICENSE_LABEL } from '@/lib/license-labels';
import { SHARE_LICENSES, type LicenseChoice } from '@/lib/music/license-sheet';

/**
 * What the files cannot say, asked without typing a link: pick a license (its text link is filled in for you) and say
 * whether the music is your own. Only "from elsewhere" shows one link field, because then people need to see where it
 * came from. Whoever shares must also confirm the right to share (the checkbox lives with the form that uses this).
 */
export function LicenseSheet({
  choice,
  onChange,
}: {
  choice: LicenseChoice;
  onChange: (c: LicenseChoice) => void;
}) {
  return (
    <div className="space-y-3">
      <select
        className="input"
        aria-label="License"
        value={choice.license}
        onChange={(e) =>
          onChange({ ...choice, license: e.target.value as LicenseChoice['license'] })
        }
      >
        {SHARE_LICENSES.map((l) => (
          <option key={l} value={l}>
            {LICENSE_LABEL[l] ?? l}
          </option>
        ))}
      </select>
      <div
        role="radiogroup"
        aria-label="Whose music is it?"
        className="flex flex-wrap gap-4 text-sm"
      >
        <label className="flex items-center gap-2">
          <input
            type="radio"
            name="music-origin"
            checked={choice.origin === 'own'}
            onChange={() => onChange({ ...choice, origin: 'own' })}
          />
          My own music
        </label>
        <label className="flex items-center gap-2">
          <input
            type="radio"
            name="music-origin"
            checked={choice.origin === 'link'}
            onChange={() => onChange({ ...choice, origin: 'link' })}
          />
          Free-licensed music from elsewhere
        </label>
      </div>
      {choice.origin === 'link' ? (
        <input
          type="url"
          className="input"
          aria-label="Where it came from"
          value={choice.sourceLink}
          onChange={(e) => onChange({ ...choice, sourceLink: e.target.value })}
          placeholder="Page it came from (artist page, Jamendo, Internet Archive…)"
          required
        />
      ) : null}
    </div>
  );
}
