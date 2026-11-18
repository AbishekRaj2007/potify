/**
 * The web app's dark appearance (apps/web/src/app/globals.css), as React Native values: black canvas, a soft colour
 * field behind everything, translucent "liquid glass" surfaces, one red accent, large radii. Keep the two in sync.
 */
export const colors = {
  canvas: '#000000',
  panel: 'rgba(38, 38, 42, 0.55)',
  surface: 'rgba(255, 255, 255, 0.08)',
  surface2: 'rgba(255, 255, 255, 0.14)',
  surface3: 'rgba(255, 255, 255, 0.2)',
  input: 'rgba(255, 255, 255, 0.1)',
  border: 'rgba(255, 255, 255, 0.14)',
  fg: '#ffffff',
  muted: 'rgba(235, 235, 245, 0.62)',
  subtle: 'rgba(235, 235, 245, 0.34)',
  accent: '#fa243c',
  accentHover: '#ff4d63',
  good: '#30d158',
  warn: '#ff9f0a',
  bad: '#ff6961',
  glassBorder: 'rgba(255, 255, 255, 0.1)',
} as const;

/** The colour field's four lights (--field-1..4 in the web's CSS). */
export const field = {
  red: 'rgba(250, 36, 60, 0.55)',
  indigo: 'rgba(94, 92, 230, 0.5)',
  amber: 'rgba(255, 159, 10, 0.3)',
  cyan: 'rgba(40, 200, 255, 0.28)',
} as const;

export const radius = { sm: 10, md: 16, lg: 22, xl: 26, xxl: 28, pill: 999 } as const;

/** 16 px side gutter, as on the web at phone width. */
export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;

export const type = {
  hero: { fontSize: 34, fontWeight: '700' as const, letterSpacing: -0.8, color: colors.fg },
  title: { fontSize: 28, fontWeight: '700' as const, letterSpacing: -0.5, color: colors.fg },
  heading: { fontSize: 22, fontWeight: '700' as const, letterSpacing: -0.4, color: colors.fg },
  body: { fontSize: 15, color: colors.fg },
  small: { fontSize: 13, color: colors.muted, lineHeight: 18 },
  tiny: { fontSize: 11, color: colors.muted },
};

/**
 * Liquid glass, three strengths like the web's .glass / .glass-strong / .glass-thin: a translucent fill, the light
 * falling across it from the top left (sheen), a bright rim along the top edge, a faint one along the bottom, and a
 * soft shadow so it floats. Phones have no backdrop blur without a native library, so the fills are a little more
 * opaque than the web's to keep text readable over the colour field.
 */
const SHEEN =
  'linear-gradient(145deg, rgba(255,255,255,0.18) 0%, rgba(255,255,255,0.05) 36%, rgba(255,255,255,0) 58%, rgba(255,255,255,0.07) 100%)';
const RIM =
  'inset 0 1px 0 rgba(255,255,255,0.3), inset 0 -1px 0 rgba(255,255,255,0.08), 0 12px 44px rgba(0,0,0,0.5)';

export const glass = {
  backgroundColor: 'rgba(40, 40, 48, 0.55)',
  backgroundImage: SHEEN,
  borderColor: colors.glassBorder,
  borderWidth: 1,
  borderRadius: radius.lg,
  boxShadow: RIM,
} as const;

export const glassStrong = {
  ...glass,
  backgroundColor: 'rgba(28, 28, 34, 0.86)',
} as const;

export const glassThin = {
  backgroundColor: 'rgba(255, 255, 255, 0.12)',
  backgroundImage: SHEEN,
  borderColor: colors.glassBorder,
  borderWidth: 1,
  boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.3), 0 4px 14px rgba(0,0,0,0.35)',
} as const;
