# UI notes

The web app is styled after the layout and feel of Spotify's web player. It is **inspired by** that design, not a copy of
its assets: there is no Spotify logo, font, artwork or wording. The mark is our own, and the system font stack stands in
for Spotify's proprietary Circular typeface.

![Home with the queue open](screenshots/home-queue.png)
![Search](screenshots/search.png)
![Song page](screenshots/song.png)
![Phone layout](screenshots/phone.png)

## What follows the original

| Area                 | How it is done                                                                                                                                                                               |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Colours              | near-black canvas `#000`, panels `#121212`, cards `#181818`, hover `#282828`, grey text `#b3b3b3`, one green accent `#1ed760` (`globals.css` tokens)                                         |
| Shell                | left column of two rounded panels (Home/Search, then "Your Library" rows with coloured tiles), a rounded gradient main area with a sticky top bar, the player in the bottom row (`AppShell`) |
| Player bar           | three columns: cover and title left; shuffle, previous, a white circular play button, next, repeat and a thin progress bar in the middle; queue and volume right (`NowPlayingBar`)           |
| Song table           | `# / Title / Album / Availability / time` header, hover highlight, number that becomes a play button on hover, animated equaliser and green title for the playing song (`TrackList`)         |
| Home                 | time-based greeting, quick-play tiles, shelves of cover cards with a green play button that slides up on hover (`HomeView`, `Shelf`)                                                         |
| Search               | pill search box in the top bar, a "Browse all" grid of coloured tiles, then a "Top result" card and song table (`SearchView`, `TopSearch`)                                                   |
| Song / library pages | header tinted with one colour, big cover or icon tile, kind label, huge title (`TrackView`, `PageShell`)                                                                                     |
| Queue                | right-hand side panel with "Now playing" and "Next up" (a bottom sheet on phones)                                                                                                            |
| Feedback             | toasts as a coloured banner above the player; skeleton shimmer while the catalog loads                                                                                                       |
| Phones               | the sidebar becomes a tab bar; the player stacks its controls                                                                                                                                |

## What is intentionally different

- The branding, icon and app name are ours.
- "Your Library" holds this app's own sections (Offline, My music, Nearby, Publish, Stats, Settings), not playlists.
- Browse tiles are licenses (CC0, CC BY, ...) because the catalog is freely licensed music.
- The cover art is a gradient generated from each file's hash (no images are requested or copied).

## Working on the UI

Everything uses the theme tokens in `apps/web/src/app/globals.css`; prefer those over raw colours. Avoid naming a colour
token after a Tailwind utility word: a token called `base` once turned `text-base` text black, so the canvas token is
`canvas`. Keep accessible names stable (play/pause, next, previous, shuffle, volume, queue): the browser tests find
controls by them.
