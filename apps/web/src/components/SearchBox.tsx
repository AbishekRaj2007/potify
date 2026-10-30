export function SearchBox({ defaultValue = '' }: { defaultValue?: string }) {
  return (
    <form action="/search" role="search" className="mb-6 flex gap-2">
      <label htmlFor="search-input" className="sr-only">
        Search songs and artists
      </label>
      <input
        id="search-input"
        name="q"
        defaultValue={defaultValue}
        placeholder="Search songs and artists ( / )"
        className="input"
        maxLength={100}
        autoComplete="off"
      />
      <button className="btn btn-primary">Search</button>
    </form>
  );
}
