import { afterEach, describe, expect, it, vi } from 'vitest';

async function loadPalette(theme: string) {
  vi.resetModules();
  vi.stubEnv('CODIFY_THEME', theme);
  return import('./palette.js');
}

describe('palette', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('switches to the light palette after styles were used (the terminal answers about its background later)', async () => {
    const palette = await loadPalette('dark');
    // chalk caches each style on itself as a read-only property the first time it is used
    palette.chalk.dim('a');
    palette.chalk.yellow('b');

    palette.applyPalette(true);
    expect(() => palette.chalk.dim('a') + palette.chalk.yellow('b') + palette.chalk.white('c')).not.toThrow();
    expect(palette.chalk.dim('a')).not.toContain('\u001B[2m');

    palette.applyPalette(false);
    expect(palette.chalk('plain')).toBe('plain');
    palette.chalk.level = palette.chalk.level;
  });

  it('keeps the terminal colors and faint text on dark backgrounds', async () => {
    const palette = await loadPalette('dark');
    expect(palette.ACCENT).toBe('cyan');
    expect(palette.MUTED).toEqual({ dimColor: true });
    expect(palette.MUTED_BORDER).toEqual({ borderDimColor: true });
    expect(palette.muted(false)).toEqual({});
  });

  it('uses darker shades and a gray instead of faint text on light backgrounds', async () => {
    const palette = await loadPalette('light');
    expect(palette.ACCENT).toBe('#00727a');
    expect(palette.MUTED).toEqual({ color: '#6a6a6a' });
    expect(palette.muted(true)).toEqual({ color: '#6a6a6a' });
    expect(palette.BADGE).toEqual({ backgroundColor: '#d9f2f2', color: '#00626a' });

    const styled = palette.chalk.dim('a') + palette.chalk.yellow('b') + palette.chalk.white('c');
    expect(styled).not.toContain('\u001B[2m');
    expect(styled).not.toContain('\u001B[33m');
    expect(styled).not.toContain('\u001B[37m');
    expect(palette.chalk.bold('d')).toBe(palette.chalk.bold('d'));
  });

  it('uses the terminal colors with 16 colors on light backgrounds, where every dark shade would be rounded to black', async () => {
    const palette = await loadPalette('light');
    palette.applyPalette(true, 1);
    expect([palette.ACCENT, palette.WARNING, palette.SUCCESS, palette.HEADING]).toEqual(['cyan', 'yellow', 'green', 'magenta']);
    expect(palette.MUTED).toEqual({ color: 'gray' });

    const level = palette.chalk.level;
    palette.chalk.level = 1;
    try {
      expect(palette.chalk.yellow('a')).toBe('\u001B[33ma\u001B[39m');
      expect(palette.chalk.dim('b')).toBe('\u001B[90mb\u001B[39m');
      expect(palette.chalk.white('c')).not.toContain('\u001B[37m');
    } finally {
      palette.chalk.level = level;
      palette.applyPalette(true);
    }
  });

  it('stays readable on white in terminals with 256 colors, where chalk picks the nearest xterm color', async () => {
    const { default: styles } = await import('ansi-styles');
    const palette = await loadPalette('light');
    const levels = [0, 95, 135, 175, 215, 255];
    const xterm = (n: number) => (n >= 232
      ? [8 + (n - 232) * 10, 8 + (n - 232) * 10, 8 + (n - 232) * 10]
      : [levels[Math.floor((n - 16) / 36)], levels[Math.floor((n - 16) / 6) % 6], levels[(n - 16) % 6]]);
    const luminance = (rgb: number[]) => {
      const [r, g, b] = rgb.map((c) => (c / 255 <= 0.039_28 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };

    const contrast = (hex: string, background = '#ffffff') => {
      const [a, b] = [hex, background].map((c) => luminance(xterm(styles.hexToAnsi256(c)))).sort((x, y) => y - x);
      return (a + 0.05) / (b + 0.05);
    };
    for (const color of [palette.WARNING, palette.SUCCESS, palette.HEADING, palette.MUTED_COLOR!]) {
      expect(contrast(color), color).toBeGreaterThanOrEqual(4.5);
    }

    // The accent is only used bold or as a background, where 3:1 is enough. Badges and buttons are bold too.
    expect(contrast(palette.ACCENT)).toBeGreaterThanOrEqual(4.3);
    expect(contrast(palette.BADGE.color, palette.BADGE.backgroundColor)).toBeGreaterThanOrEqual(3.5);
    // Near-black text has to stay near-black: chalk turns #1f2328 into #5f5f5f, an exact gray stays
    expect(contrast(palette.BADGE_MUTED.color, palette.BADGE_MUTED.backgroundColor)).toBeGreaterThanOrEqual(12);
    expect(contrast(palette.BUTTON.color, palette.BUTTON.backgroundColor)).toBeGreaterThanOrEqual(12);
    expect(contrast(palette.BUTTON_FOCUSED.color, palette.BUTTON_FOCUSED.backgroundColor)).toBeGreaterThanOrEqual(4.3);
  });
});
