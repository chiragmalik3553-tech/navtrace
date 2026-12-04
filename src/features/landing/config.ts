/** Scroll distance per chapter, in viewport heights (each non-final <section> is 180vh). */
export const SECTION_SCROLL_VH = 1.8;
/** Last formation index (0..6 → 7 formations / 7 chapters). */
export const LAST_FORMATION = 6;

/** Below this width: header links + chapter rail hidden, particle layout collapses to centred (uLayout = 0). */
export const BREAKPOINT_NARROW = 820;
/** Below this height: hero "Scroll to explore" indicator hidden (prevents CTA overlap). */
export const SHORT_VIEWPORT = 760;

export const PARTICLES = {
  desktop: 90000,
  mobile: 36000,
  /** min(innerWidth, innerHeight) below this → mobile particle budget. */
  mobileMinSide: 700,
  haloFraction: 0.12,
  gainReference: 63000,
  maxDpr: 1.75,
  baseSize: 1.7,
} as const;

export type PaletteName = 'Ember & Cobalt' | 'Glacier' | 'Solar';
export type Density = 'Low' | 'Balanced' | 'High';

/** Order: blue, light blue, orange, red, violet → shader uniforms uBlue, uLBlue, uOrange, uRed, uViolet. */
export const PALETTES: Record<PaletteName, readonly [string, string, string, string, string]> = {
  'Ember & Cobalt': ['#426BFF', '#7296FF', '#FF6537', '#FF493B', '#8960D8'],
  Glacier: ['#3558F0', '#9CCBFF', '#DDEBFF', '#86E1FF', '#6C74F0'],
  Solar: ['#7A3BF0', '#B98BFF', '#FFB13D', '#FF4E3A', '#E0569B'],
};

export const DENSITY: Record<Density, number> = { Low: 0.4, Balanced: 0.7, High: 1.0 };

export interface LandingOptions {
  palette: PaletteName;
  density: Density;
  motionSpeed: number;
}

export const DEFAULT_OPTIONS: LandingOptions = {
  palette: 'Ember & Cobalt',
  density: 'Balanced',
  motionSpeed: 1,
};
