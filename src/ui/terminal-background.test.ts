import { describe, expect, it } from 'vitest';

import { needsTerminalQuery } from './palette.js';
import { parseBackgroundLuminance } from './terminal-background.js';

describe('parseBackgroundLuminance', () => {
  it('reads 1 to 4 hex digits per channel', () => {
    expect(parseBackgroundLuminance('\u001B]11;rgb:ffff/ffff/ffff\u001B\\')).toBeCloseTo(1);
    expect(parseBackgroundLuminance('\u001B]11;rgb:00/00/00\u0007')).toBe(0);
    // Clear Light: a light blue-gray
    expect(parseBackgroundLuminance('\u001B]11;rgb:e4e4/eaea/f1f1\u001B\\\u001B[?62;22c')).toBeGreaterThan(0.4);
    // A dark theme
    expect(parseBackgroundLuminance('\u001B]11;rgb:1e1e/1e1e/2e2e\u001B\\')).toBeLessThan(0.4);
  });

  it('is null without an answer', () => {
    expect(parseBackgroundLuminance('\u001B[?62;22c')).toBeNull();
    expect(parseBackgroundLuminance('')).toBeNull();
  });
});

describe('needsTerminalQuery', () => {
  it('only asks the terminal when nothing else says', () => {
    expect(needsTerminalQuery({}, 'auto')).toBe(true);
    expect(needsTerminalQuery({ COLORFGBG: '0;15' }, 'auto')).toBe(false);
    expect(needsTerminalQuery({ CODIFY_THEME: 'dark' }, 'auto')).toBe(false);
    expect(needsTerminalQuery({}, 'light')).toBe(false);
  });
});
