import baseChalk from 'chalk';

import { Settings } from '../settings/settings.js';
import { queryTerminalBackground } from './terminal-background.js';

let detectedLight: boolean | null = null;

/**
 * Whether the terminal has a light background. `CODIFY_THEME=light|dark` decides, then the theme setting, then
 * `COLORFGBG` (set by iTerm2, Konsole, rxvt and others: `foreground;background`, colors 7 and 9 to 15 are light), then
 * what the terminal answered when asked (`detectTerminalTheme`: Terminal.app and others). Unknown means dark.
 */
export function isLightBackground(
  env: NodeJS.ProcessEnv = process.env,
  setting: string = Settings.get('theme'),
  detected: boolean | null = detectedLight,
): boolean {
  const theme = env.CODIFY_THEME?.toLowerCase();
  if (theme === 'light' || theme === 'dark') {
    return theme === 'light';
  }

  if (setting === 'light' || setting === 'dark') {
    return setting === 'light';
  }

  if (env.COLORFGBG) {
    const background = Number(env.COLORFGBG.split(';').at(-1));
    return Number.isSafeInteger(background) && (background === 7 || (background >= 9 && background <= 15));
  }

  return detected ?? false;
}

/** Whether the Auto theme has to ask the terminal: nothing else says which background it has */
export function needsTerminalQuery(env: NodeJS.ProcessEnv = process.env, setting: string = Settings.get('theme')): boolean {
  return !['dark', 'light'].includes(env.CODIFY_THEME?.toLowerCase() ?? '')
    && setting !== 'dark' && setting !== 'light' && !env.COLORFGBG;
}

/*
 * The colors of the terminal UI. On a dark background they are the terminal's own colors. On a light one the
 * terminal's cyan, yellow and green are too pale to read on white (around 3:1 in Terminal.app, worse in iTerm2) and
 * faint text is a light gray, so darker shades are used instead (each at least 5:1 on white) and metadata is a dark
 * gray (6.4:1) instead of faint. They are live bindings: `applyPalette` changes them for every importer.
 *
 * Terminals without truecolor (Terminal.app) get chalk's nearest 256-color entry, and chalk rounds to the wrong steps
 * of xterm's color cube: #8a5a00 came out as a pale #af8700. The shades are picked so that entry is dark enough too
 * (palette.test.ts checks).
 */

/** The accent (teal, from the logo): pointers, selection, focused rows and badges */
export let ACCENT: string;
/** Section headings in lists (the browser's Popular, All templates, categories) */
export let HEADING: string;
/** Modify, warnings, values still needed */
export let WARNING: string;
/** Create, success */
export let SUCCESS: string;
/** Metadata (descriptions, sources, hints). Faint on dark backgrounds, gray on light ones. */
export let MUTED_COLOR: string | undefined;
/** Props for an Ink `<Text>` with metadata: `<Text {...MUTED}>` instead of `<Text dimColor>` */
export let MUTED: { color?: string; dimColor?: boolean };
/** Props for a muted Ink `<Box>` border: `<Box {...MUTED_BORDER}>` instead of `borderDimColor` */
export let MUTED_BORDER: { borderColor?: string; borderDimColor?: boolean };
/**
 * Badges: section titles, the focused resource, the selected tab and suggestion. Dark backgrounds draw them in the
 * accent, inverted. On light ones a solid teal block is heavy, so they are a pale teal tint with dark teal text.
 */
export let BADGE: { backgroundColor?: string; color: string; inverse?: boolean };
/** The border of boxes (the browser's details, the form's help, the chat input): gray, a light gray on white */
export let BOX_BORDER: string;
/** Badges that aren't focused (the other resources in a form) */
export let BADGE_MUTED: { backgroundColor: string; color: string };
/** Buttons (codify settings): the focused one on the accent, the others on a quiet gray. `{ backgroundColor, color }` */
export let BUTTON: { backgroundColor: string; color: string };
export let BUTTON_FOCUSED: { backgroundColor: string; color: string };
let lightStyles: null | Record<string, string>;

/** Sets the colors above for a light or dark background (`colorLevel`: chalk's, 1 is 16 colors) */
export function applyPalette(isLight: boolean, colorLevel: number = baseChalk.level): void {
  // With 16 colors chalk rounds every dark shade below to black, so the UI came out black and white: use the
  // terminal's own colors there and let its theme make them readable
  const shades = isLight && colorLevel !== 1;
  ACCENT = shades ? '#00727a' : 'cyan';
  HEADING = shades ? '#7a0f7a' : 'magenta';
  WARNING = shades ? '#7d4b00' : 'yellow';
  SUCCESS = shades ? '#157f14' : 'green';
  // A neutral gray: chalk maps an exact gray to the gray ramp of 256 color terminals, which keeps it the same
  MUTED_COLOR = isLight ? (shades ? '#6a6a6a' : 'gray') : undefined;
  MUTED = isLight ? { color: MUTED_COLOR } : { dimColor: true };
  // Box borders and rules are lighter than text on white, so they frame without competing
  MUTED_BORDER = isLight ? { borderColor: '#c8c8c8' } : { borderDimColor: true };
  BOX_BORDER = isLight ? '#c8c8c8' : 'gray';
  BADGE = isLight ? { backgroundColor: '#d9f2f2', color: '#00626a' } : { color: ACCENT, inverse: true };
  BADGE_MUTED = isLight ? { backgroundColor: '#eeeeee', color: '#1c1c1c' } : { backgroundColor: 'gray', color: 'white' };
  // Hex text colors: many terminals draw bold 'black' as gray, which is unreadable on the accent
  BUTTON = isLight ? { backgroundColor: '#eeeeee', color: '#1c1c1c' } : { backgroundColor: '#3a3a3a', color: '#e4e4e4' };
  BUTTON_FOCUSED = isLight ? { backgroundColor: ACCENT, color: '#ffffff' } : { backgroundColor: 'cyan', color: '#000000' };
  // Faint text is a light gray on white: gray instead (a hex shade, or the terminal's gray with 16 colors)
  lightStyles = isLight
    ? shades
      ? {
        cyan: ACCENT, dim: MUTED_COLOR!, gray: MUTED_COLOR!, green: SUCCESS, grey: MUTED_COLOR!, magenta: HEADING,
        yellow: WARNING, yellowBright: WARNING,
      }
      : { dim: 'gray' }
    : null;
}

applyPalette(isLightBackground());

/**
 * For the Auto theme in terminals that don't set COLORFGBG: asks the terminal for its background and switches the
 * palette when it's light. Called by the init hook, before anything is drawn.
 */
export async function detectTerminalTheme(): Promise<void> {
  if (!needsTerminalQuery()) {
    return;
  }

  detectedLight = await queryTerminalBackground();
  applyPalette(isLightBackground());
}

/** Props for a `<Text>` that is muted only when `muted` is true */
export function muted(isMuted: boolean | undefined): { color?: string; dimColor?: boolean } {
  return isMuted ? MUTED : {};
}

/**
 * chalk with the palette: on light backgrounds `chalk.dim`, `gray`, `cyan`, `yellow`, `green` and `magenta` are the
 * darker shades above and `white` is the terminal's own text color (white is invisible on white). Unchanged on dark
 * backgrounds. Import it instead of chalk for anything shown in the terminal.
 */
export const chalk: typeof baseChalk = new Proxy((() => {}) as unknown as typeof baseChalk, {
  // The target is an empty stand-in, never chalk itself: chalk caches each style on the instance the first time it's
  // used, as a read-only property, and a proxy must return a read-only property of its target as it is. With chalk
  // as the target, switching to the light palette after a style was used (the terminal's answer about its background
  // arrives later) threw "'get' on proxy: property 'dim' is a read-only and non-configurable data property".
  get(_target, property) {
    if (lightStyles && property === 'white') {
      return baseChalk.visible;
    }

    const style = lightStyles && typeof property === 'string' ? lightStyles[property] : undefined;
    if (style) {
      return style.startsWith('#') ? baseChalk.hex(style) : Reflect.get(baseChalk, style, baseChalk) as unknown;
    }

    return Reflect.get(baseChalk, property, baseChalk) as unknown;
  },
  set(_target, property, value) {
    return Reflect.set(baseChalk, property, value, baseChalk);
  },
  apply(_target, _this, args: unknown[]) {
    return (baseChalk as unknown as (...a: unknown[]) => string)(...args);
  },
});
