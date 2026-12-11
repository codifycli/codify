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
    expect(palette.MUTED).toEqual({ color: '#5f5f5f' });
    expect(palette.muted(true)).toEqual({ color: '#5f5f5f' });

    const styled = palette.chalk.dim('a') + palette.chalk.yellow('b') + palette.chalk.white('c');
    expect(styled).not.toContain('\u001B[2m');
    expect(styled).not.toContain('\u001B[33m');
    expect(styled).not.toContain('\u001B[37m');
    expect(palette.chalk.bold('d')).toBe(palette.chalk.bold('d'));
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

    const contrast = (hex: string) => 1.05 / (luminance(xterm(styles.hexToAnsi256(hex))) + 0.05);
    for (const color of [palette.WARNING, palette.SUCCESS, palette.HEADING, palette.MUTED_COLOR!]) {
      expect(contrast(color), color).toBeGreaterThanOrEqual(4.5);
    }

    // The accent is only used bold or as a background, where 3:1 is enough
    expect(contrast(palette.ACCENT)).toBeGreaterThanOrEqual(4.3);
  });
});
