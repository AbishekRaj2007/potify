# UI notes

The web app is styled after the look and feel of Apple Music, with translucent "liquid glass" surfaces. It is **inspired
by** that design, not a copy of its assets: there is no Apple logo, artwork or wording. The mark is our own, and the
system font stack stands in for San Francisco (it renders as San Francisco on Apple devices and a neutral sans elsewhere).
It replaced the earlier Spotify-style interface (`docs/decisions.md` 0021 and 0025).

![Home with the queue open (dark)](screenshots/home-queue.png)
![Home (light)](screenshots/home-light.png)
![Search](screenshots/search.png)
![Song page](screenshots/song.png)
![Phone layout](screenshots/phone.png)

## What it is made of

| Area            | How it is done                                                                                                                                                                                                                                                                                                                   |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Appearance      | a dark and a light palette that follow the system (`prefers-color-scheme`, or `data-theme="light"` / `"dark"` to force one). One red accent `#fa243c` (a deeper red in light, for contrast). Tokens in `globals.css`                                                                                                             |
| Liquid glass    | `.glass`, `.glass-strong`, `.glass-thin`: a translucent fill, a strong blur with extra saturation, a bright specular rim on the top edge, a soft shadow. They float over a fixed, blurred colour field so there is something to refract. Falls back to a more opaque fill without `backdrop-filter` or with reduced transparency |
| Shell           | one floating glass sidebar (a search field, Home, then the Library rows with red icons), content straight on the background with a sticky back/forward bar (`AppShell`)                                                                                                                                                          |
| Player          | a glass toolbar along the top (like Apple Music on the web): transport on the left, a now-playing capsule with artwork, title, artist and scrubber in the middle, queue and volume on the right. On phones it becomes a floating mini player above a floating glass tab bar (`NowPlayingBar`)                                    |
| Cards and lists | artwork cards without boxes (rounded 14px artwork, a glass play button on hover), rounded list rows with a red title and equaliser for the playing song (`Shelf`, `TrackList`)                                                                                                                                                   |
| Pages           | a large rounded artwork tile with a soft glow of its colour, a red kind label and a bold title (`PageShell`, `TrackView`); sections are glass sheets                                                                                                                                                                             |
| Feedback        | toasts are floating glass pills with a coloured dot; the queue is a glass "Up Next" panel (a sheet on phones)                                                                                                                                                                                                                    |
| Icon            | a red rounded square with sound-wave bars (`scripts/generate-icons.mjs` writes the PNGs)                                                                                                                                                                                                                                         |

## What is intentionally different

- The branding, icon and app name are ours.
- "Library" holds this app's own sections (Offline, My music, Nearby, Publish, Stats, Settings), not playlists.
- Browse tiles are licenses (CC0, CC BY, ...) because the catalog is freely licensed music.
- The cover art is a gradient generated from each file's hash (no images are requested or copied).

## Working on the UI

Use the theme tokens in `apps/web/src/app/globals.css` (`text-fg`, `text-muted`, `bg-surface`, `text-accent`, ...) and the
glass classes; avoid raw colours so both appearances keep working. Component classes (`.btn`, `.icon-btn`, `.glass`, ...)
live in the `components` layer so Tailwind utilities like `hidden` or `md:grid` can still override them. Avoid naming a
colour token after a Tailwind utility word: a token called `base` once turned `text-base` text black, so the canvas token
is `canvas`. Keep accessible names stable (play/pause, next, previous, shuffle, volume, queue): the browser tests find
controls by them.
