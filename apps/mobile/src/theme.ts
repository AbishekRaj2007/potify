/**
 * The web app's dark appearance (apps/web/src/app/globals.css), as React Native values: black canvas, translucent
 * "glass" surfaces, one red accent, large radii. Keep the two in sync when either changes.
 */
export const colors = {
  canvas: '#000000',
  panel: 'rgba(38, 38, 42, 0.55)',
  surface: 'rgba(255, 255, 255, 0.08)',
  surface2: 'rgba(255, 255, 255, 0.14)',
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
  glass: 'rgba(40, 40, 48, 0.36)',
  glassStrong: 'rgba(28, 28, 34, 0.92)',
  glassBorder: 'rgba(255, 255, 255, 0.1)',
} as const;

export const radius = { sm: 10, md: 16, lg: 22, xl: 26, pill: 999 } as const;

/** 16 px side gutter, as on the web at phone width. */
export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 } as const;

export const type = {
  title: { fontSize: 28, fontWeight: '700' as const, letterSpacing: -0.5, color: colors.fg },
  heading: { fontSize: 20, fontWeight: '700' as const, letterSpacing: -0.3, color: colors.fg },
  body: { fontSize: 15, color: colors.fg },
  small: { fontSize: 13, color: colors.muted },
  tiny: { fontSize: 11, color: colors.muted },
};

/** Glass surface (the web's `.glass`): translucent fill, hairline rim, soft shadow. */
export const glass = {
  backgroundColor: colors.glass,
  borderColor: colors.glassBorder,
  borderWidth: 1,
  borderRadius: radius.lg,
  boxShadow: '0 12px 44px rgba(0, 0, 0, 0.5)',
} as const;
