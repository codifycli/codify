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
    expect(palette.MUTED).toEqual({ color: '#333333' });
    expect(palette.muted(true)).toEqual({ color: '#333333' });

    const styled = palette.chalk.dim('a') + palette.chalk.yellow('b') + palette.chalk.white('c');
    expect(styled).not.toContain('\u001B[2m');
    expect(styled).not.toContain('\u001B[33m');
    expect(styled).not.toContain('\u001B[37m');
    expect(palette.chalk.bold('d')).toBe(palette.chalk.bold('d'));
  });
});
