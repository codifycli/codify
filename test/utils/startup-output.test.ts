import { describe, expect, it } from 'vitest';

import { StartupOutputFilter, startupMarker, stripStartupOutput } from '../../src/utils/startup-output.js';

describe('startup output', () => {
  it('prints the marker in two parts, so tracing the command does not print it', () => {
    const { command, marker } = startupMarker();
    expect(command).not.toContain(marker);
    expect(marker).toMatch(/^__codify_start_\w{12}__$/);
  });

  it('drops what comes before the marker and its line break', () => {
    expect(stripStartupOutput('Welcome back!\r\n__codify_start_x__\r\nv22.1.0\r\n', '__codify_start_x__')).toBe('v22.1.0\r\n');
    expect(stripStartupOutput('__codify_start_x__\nok', '__codify_start_x__')).toBe('ok');
  });

  it('keeps everything when the marker never comes', () => {
    expect(stripStartupOutput('bash: exit 1', '__codify_start_x__')).toBe('bash: exit 1');
  });

  it('holds output back until the marker, also when it is split between chunks', () => {
    const filter = new StartupOutputFilter('__codify_start_x__');
    expect(filter.push('Good morning\r\n__codify_')).toBe('');
    expect(filter.push('start_x__\r')).toBe('');
    expect(filter.push('\nline 1\r\n')).toBe('line 1\r\n');
    expect(filter.push('line 2')).toBe('line 2');
    expect(filter.finish()).toBe('');
    expect(filter.markerFound).toBe(true);
  });

  it('returns the held back output when the command ends without the marker', () => {
    const filter = new StartupOutputFilter('__codify_start_x__');
    expect(filter.push('zsh: command not found')).toBe('');
    expect(filter.finish()).toBe('zsh: command not found');
  });
});
