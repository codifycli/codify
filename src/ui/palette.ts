import baseChalk from 'chalk';

import { Settings } from '../settings/settings.js';

/**
 * Whether the terminal has a light background. `CODIFY_THEME=light|dark` decides, then the theme setting, else
 * `COLORFGBG` (set by iTerm2, Konsole, rxvt and others: `foreground;background`, colors 7 and 9 to 15 are light).
 * Unknown means dark.
 */
export function isLightBackground(env: NodeJS.ProcessEnv = process.env, setting: string = Settings.get('theme')): boolean {
  const theme = env.CODIFY_THEME?.toLowerCase();
  if (theme === 'light' || theme === 'dark') {
    return theme === 'light';
  }

  if (setting === 'light' || setting === 'dark') {
    return setting === 'light';
  }

  const background = Number(env.COLORFGBG?.split(';').at(-1));
  return Number.isSafeInteger(background) && (background === 7 || (background >= 9 && background <= 15));
}

/**
 * The colors of the terminal UI. On a dark background they are the terminal's own colors. On a light one the
 * terminal's cyan, yellow and green are too pale to read on white (around 3:1 in Terminal.app, worse in iTerm2) and
 * faint text is a light gray, so darker shades are used instead (each at least 5:1 on white, the gray 12.6:1) and metadata is a
 * readable gray instead of faint.
 */
const isLight = isLightBackground();

/** The accent (teal, from the logo): pointers, selection, focused rows and badges */
export const ACCENT = isLight ? '#00727a' : 'cyan';
/** Section headings in lists (the browser's Popular, All templates, categories) */
export const HEADING = isLight ? '#8b1d8b' : 'magenta';
/** Modify, warnings, values still needed */
export const WARNING = isLight ? '#8a5a00' : 'yellow';
/** Create, success */
export const SUCCESS = isLight ? '#1a7f37' : 'green';
/** Metadata (descriptions, sources, hints). Faint on dark backgrounds, gray on light ones. */
export const MUTED_COLOR = isLight ? '#333333' : undefined;

/** Props for an Ink `<Text>` with metadata: `<Text {...MUTED}>` instead of `<Text dimColor>` */
export const MUTED: { color?: string; dimColor?: boolean } = isLight ? { color: MUTED_COLOR } : { dimColor: true };

/** Props for a `<Text>` that is muted only when `muted` is true */
export function muted(isMuted: boolean | undefined): { color?: string; dimColor?: boolean } {
  return isMuted ? MUTED : {};
}

const LIGHT_STYLES: Record<string, string> = {
  cyan: ACCENT, dim: MUTED_COLOR!, gray: MUTED_COLOR!, green: SUCCESS, grey: MUTED_COLOR!, magenta: HEADING,
  yellow: WARNING, yellowBright: WARNING,
};

/**
 * chalk with the palette: on light backgrounds `chalk.dim`, `gray`, `cyan`, `yellow`, `green` and `magenta` are the
 * darker shades above and `white` is the terminal's own text color (white is invisible on white). Unchanged on dark
 * backgrounds. Import it instead of chalk for anything shown in the terminal.
 */
export const chalk: typeof baseChalk = isLight
  ? new Proxy(baseChalk, {
    get(target, property, receiver) {
      if (property === 'white') {
        return baseChalk.visible;
      }

      const hex = typeof property === 'string' ? LIGHT_STYLES[property] : undefined;
      return hex ? baseChalk.hex(hex) : Reflect.get(target, property, receiver) as unknown;
    },
  })
  : baseChalk;

/** Props for a muted Ink `<Box>` border: `<Box {...MUTED_BORDER}>` instead of `borderDimColor` */
export const MUTED_BORDER: { borderColor?: string; borderDimColor?: boolean } = isLight
  ? { borderColor: MUTED_COLOR }
  : { borderDimColor: true };
