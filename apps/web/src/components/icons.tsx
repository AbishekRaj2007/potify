import type { SVGProps } from 'react';

/** Small inline icon set (own drawings, 24x24, currentColor). Sized by the parent via className. */
type P = SVGProps<SVGSVGElement>;
const base = (p: P): P => ({
  viewBox: '0 0 24 24',
  width: 24,
  height: 24,
  fill: 'currentColor',
  'aria-hidden': true,
  focusable: false,
  ...p,
});

export const HomeIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M12.5 3.2a1 1 0 0 0-1 0L3 8.4V21h7v-6h4v6h7V8.4z" />
  </svg>
);
export const HomeOutline = (p: P) => (
  <svg {...base(p)}>
    <path d="M12.5 3.2a1 1 0 0 0-1 0L3 8.4V21h7v-6h4v6h7V8.4zM19 19h-3v-6H8v6H5V9.5l7-4.2 7 4.2z" />
  </svg>
);
export const SearchIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M10.5 3a7.5 7.5 0 1 0 4.55 13.46l4.74 4.74 1.41-1.41-4.74-4.74A7.5 7.5 0 0 0 10.5 3zm0 2a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11z" />
  </svg>
);
export const LibraryIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M3 3h2v18H3zm5 0h2v18H8zm5.2.6 1.9-.5 4.6 17.4-1.9.5z" />
  </svg>
);
export const HeartIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 21.2 3.9 13.1a5.4 5.4 0 0 1 7.6-7.6l.5.5.5-.5a5.4 5.4 0 0 1 7.6 7.6z" />
  </svg>
);
export const HeartOutline = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 21.2 3.9 13.1a5.4 5.4 0 0 1 7.6-7.6l.5.5.5-.5a5.4 5.4 0 0 1 7.6 7.6zm0-2.8 6.7-6.7a3.4 3.4 0 0 0-4.8-4.8L12 8.8 10.1 6.9a3.4 3.4 0 0 0-4.8 4.8z" />
  </svg>
);
export const PlusIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M11 4h2v7h7v2h-7v7h-2v-7H4v-2h7z" />
  </svg>
);
export const ArrowLeftIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M15.5 3.6 7.1 12l8.4 8.4 1.4-1.4L9.9 12l7-7z" />
  </svg>
);
export const ArrowRightIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M8.5 3.6 7.1 5l7 7-7 7 1.4 1.4L16.9 12z" />
  </svg>
);
export const DownloadIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M11 3h2v9.6l3.3-3.3 1.4 1.4L12 16.4l-5.7-5.7 1.4-1.4L11 12.6zM4 19h16v2H4z" />
  </svg>
);
export const NoteIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M19 2v14.5a3.5 3.5 0 1 1-2-3.16V6.2L9 8v10.5a3.5 3.5 0 1 1-2-3.16V5.6z" />
  </svg>
);
export const WifiIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 18.5a1.75 1.75 0 1 0 0 3.5 1.75 1.75 0 0 0 0-3.5zM12 13c-1.9 0-3.6.8-4.9 2l1.4 1.4A5.6 5.6 0 0 1 12 15c1.5 0 2.8.6 3.5 1.4l1.4-1.4A7.6 7.6 0 0 0 12 13zm0-5c-3.3 0-6.2 1.3-8.3 3.4l1.4 1.4A10.6 10.6 0 0 1 12 10c2.9 0 5.5 1.1 6.9 2.8l1.4-1.4C18.2 9.3 15.3 8 12 8zm0-5C7.9 3 4.2 4.7 1.5 7.4l1.4 1.4C5.2 6.5 8.4 5 12 5s6.8 1.5 9.1 3.8l1.4-1.4C19.8 4.7 16.1 3 12 3z" />
  </svg>
);
export const UploadIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 3 5.3 9.7l1.4 1.4L11 6.8V17h2V6.8l4.3 4.3 1.4-1.4zM4 19h16v2H4z" />
  </svg>
);
export const ChartIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M4 20V10h3.5v10zm6.25 0V4h3.5v16zM16.5 20v-7H20v7z" />
  </svg>
);
export const SlidersIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M4 6h8.2a3 3 0 0 1 5.6 0H20v2h-2.2a3 3 0 0 1-5.6 0H4zm13 1a1 1 0 1 0-2 0 1 1 0 0 0 2 0zM4 16h2.2a3 3 0 0 1 5.6 0H20v2h-8.2a3 3 0 0 1-5.6 0H4zm6 1a1 1 0 1 0-2 0 1 1 0 0 0 2 0z" />
  </svg>
);
export const PlayIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M7 3.5v17a.7.7 0 0 0 1.05.6l14-8.5a.7.7 0 0 0 0-1.2l-14-8.5A.7.7 0 0 0 7 3.5z" />
  </svg>
);
export const PauseIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M5.7 3h2.8a.7.7 0 0 1 .7.7v16.6a.7.7 0 0 1-.7.7H5.7a.7.7 0 0 1-.7-.7V3.7a.7.7 0 0 1 .7-.7zm9.8 0h2.8a.7.7 0 0 1 .7.7v16.6a.7.7 0 0 1-.7.7h-2.8a.7.7 0 0 1-.7-.7V3.7a.7.7 0 0 1 .7-.7z" />
  </svg>
);
export const SkipBackIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M6 3h2v7.6L19.1 4a.7.7 0 0 1 1 .6v14.8a.7.7 0 0 1-1 .6L8 13.4V21H6z" />
  </svg>
);
export const SkipForwardIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M18 3h-2v7.6L4.9 4a.7.7 0 0 0-1 .6v14.8a.7.7 0 0 0 1 .6L16 13.4V21h2z" />
  </svg>
);
export const ShuffleIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M18.8 3.3 22.5 7l-3.7 3.7-1.4-1.4L18.7 8H16c-1 0-1.8.4-2.4 1.2l-1.1 1.6-1.3-1.8 1-1.4A4.9 4.9 0 0 1 16 6h2.7l-1.3-1.3zM2 6h3.5c1.6 0 3 .8 4 2.1l5.6 7.8c.6.7 1.4 1.1 2.4 1.1h1.2l-1.3-1.3 1.4-1.4 3.7 3.7-3.7 3.7-1.4-1.4 1.3-1.3H17.5c-1.6 0-3-.8-4-2.1L7.9 9.2C7.3 8.4 6.5 8 5.5 8H2zm0 10h3.5c.8 0 1.6-.3 2.2-.9l1.7-2 1.5 1.3-1.7 2A5 5 0 0 1 5.5 18H2z" />
  </svg>
);
export const RepeatIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M6 5h11.2l-1.8-1.8 1.4-1.4 4.2 4.2-4.2 4.2-1.4-1.4L17.2 7H6a2 2 0 0 0-2 2v2H2V9a4 4 0 0 1 4-4zm12 14H6.8l1.8 1.8-1.4 1.4L3 18l4.2-4.2 1.4 1.4L6.8 17H18a2 2 0 0 0 2-2v-2h2v2a4 4 0 0 1-4 4z" />
  </svg>
);
export const RepeatOneIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M6 5h11.2l-1.8-1.8 1.4-1.4 4.2 4.2-4.2 4.2-1.4-1.4L17.2 7H6a2 2 0 0 0-2 2v2H2V9a4 4 0 0 1 4-4zm12 14H6.8l1.8 1.8-1.4 1.4L3 18l4.2-4.2 1.4 1.4L6.8 17H18a2 2 0 0 0 2-2v-2h2v2a4 4 0 0 1-4 4zM11 9.5h1.6v5H11v-3.1l-.8.4-.5-1z" />
  </svg>
);
export const VolumeIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M13 3.5v17a.5.5 0 0 1-.8.4L7 17H3.5A1.5 1.5 0 0 1 2 15.5v-7A1.5 1.5 0 0 1 3.5 7H7l5.2-3.9a.5.5 0 0 1 .8.4zm3.2 3.2 1.4-1.4a9 9 0 0 1 0 13.4l-1.4-1.4a7 7 0 0 0 0-10.6zm-2.8 2.8 1.4-1.4a5 5 0 0 1 0 7.8l-1.4-1.4a3 3 0 0 0 0-5z" />
  </svg>
);
export const MuteIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M13 3.5v17a.5.5 0 0 1-.8.4L7 17H3.5A1.5 1.5 0 0 1 2 15.5v-7A1.5 1.5 0 0 1 3.5 7H7l5.2-3.9a.5.5 0 0 1 .8.4zm4.6 6.1 2.1-2.1 1.4 1.4-2.1 2.1 2.1 2.1-1.4 1.4-2.1-2.1-2.1 2.1-1.4-1.4 2.1-2.1-2.1-2.1 1.4-1.4z" />
  </svg>
);
export const QueueIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M15 15H3v-2h12zm0-4H3V9h12zM3 7V5h12v2zm14 .6v6.9a3 3 0 1 1-2-2.83V5.6zM21 17v-2h-2v2h-2v2h2v2h2v-2h2v-2z" />
  </svg>
);
export const CheckIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M9.2 16.2 4.8 11.8 3.4 13.2l5.8 5.8L21 7.2l-1.4-1.4z" />
  </svg>
);
export const CloseIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="m5.7 4.3 6.3 6.3 6.3-6.3 1.4 1.4-6.3 6.3 6.3 6.3-1.4 1.4-6.3-6.3-6.3 6.3-1.4-1.4 6.3-6.3-6.3-6.3z" />
  </svg>
);
/** Our own mark (not any other service's): a red rounded square with a note and three sound-wave bars. */
export const LogoMark = (p: P) => (
  <svg {...base({ width: 32, height: 32, ...p })}>
    <defs>
      <linearGradient id="lm-g" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#ff6a7a" />
        <stop offset="1" stopColor="#fa243c" />
      </linearGradient>
    </defs>
    <rect width="24" height="24" rx="6.5" fill="url(#lm-g)" />
    <path
      d="M6.5 12.2h1.8v-1.6H6.5zm3.2 3.6h1.8V8.2H9.7zm3.2-2.4h1.8v-2.8h-1.8zm3.2 1.4h1.8v-5.6h-1.8z"
      fill="#fff"
      transform="translate(0 .2)"
    />
  </svg>
);
export const ClockIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16zm1-13h-2v6l4.7 2.8 1-1.7-3.7-2.2z" />
  </svg>
);
export const FlagIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M5 2h2v2h12.5l-2 5 2 5H7v8H5zm2 4v6h9.4l-1.2-3 1.2-3z" />
  </svg>
);
export const MoonIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 3a9 9 0 1 0 9 9 7 7 0 0 1-9-9z" />
  </svg>
);
