'use client';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { SearchIcon } from './icons';

/** The pill search box in the top bar. Typing updates the results (after a short pause); Enter searches immediately. */
export function TopSearch() {
  const router = useRouter();
  const params = useSearchParams();
  const fromUrl = params.get('q') ?? '';
  const [value, setValue] = useState(fromUrl);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => setValue(fromUrl), [fromUrl]);

  const go = (v: string) =>
    router.replace(
      v.trim() ? `/search?q=${encodeURIComponent(v.trim().slice(0, 100))}` : '/search',
    );
  return (
    <form
      role="search"
      action="/search"
      className="relative w-full max-w-[364px]"
      onSubmit={(e) => {
        e.preventDefault();
        if (timer.current) clearTimeout(timer.current);
        go(value);
      }}
    >
      <label htmlFor="search-input" className="sr-only">
        Search songs and artists
      </label>
      <SearchIcon className="text-muted pointer-events-none absolute top-1/2 left-3 h-5 w-5 -translate-y-1/2" />
      <input
        id="search-input"
        name="q"
        value={value}
        maxLength={100}
        autoComplete="off"
        placeholder="What do you want to play?"
        onChange={(e) => {
          setValue(e.target.value);
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => go(e.target.value), 250);
        }}
        className="h-12 w-full rounded-full border border-transparent bg-[#242424] pr-4 pl-11 text-sm text-white transition placeholder:text-[#b3b3b3] hover:border-[#727272] hover:bg-[#2a2a2a] focus:border-white focus:outline-none"
      />
    </form>
  );
}
