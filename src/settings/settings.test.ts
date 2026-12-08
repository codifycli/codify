import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ctx } from '../events/context.js';
import { isLightBackground } from '../ui/shell-highlight.js';
import { VerbosityLevel } from '../utils/verbosity-level.js';
import { rememberForMs } from '../variables/remembered-answers.js';
import { SECTIONS, Settings } from './settings.js';

describe('Settings', () => {
  let dir: string;
  let file: string;
  const env = { ...process.env };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codify-settings-'));
    file = path.join(dir, 'settings.json');
    Settings.useFile(file);
  });

  afterEach(() => {
    Settings.useFile(undefined);
    process.env = { ...env };
    fs.rmSync(dir, { force: true, recursive: true });
  });

  it('uses the defaults without a file', () => {
    expect(Settings.get('sudo-password')).toBe('once');
    expect(Settings.get('command-output')).toBe('sudo');
    expect(Settings.isSaved('channel')).toBe(false);
  });

  it('saves values to the file and reads them back', () => {
    Settings.set('sudo-password', 'every-time');
    Settings.set('command-output', 'VERBOSE');

    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ 'command-output': 'verbose', 'sudo-password': 'every-time' });
    Settings.useFile(file);
    expect(Settings.get('sudo-password')).toBe('every-time');
    expect(Settings.get('command-output')).toBe('verbose');
    expect(Settings.isSaved('sudo-password')).toBe(true);
  });

  it('rejects unknown settings and values, naming the allowed ones', () => {
    expect(() => Settings.set('colour', 'on')).toThrow(/Unknown setting "colour"\. Settings: sudo-password, approvals/);
    expect(() => Settings.set('channel', 'nightly')).toThrow('channel must be one of: stable, beta');
  });

  it('ignores values in the file that are no longer allowed', () => {
    fs.writeFileSync(file, JSON.stringify({ channel: 'nightly', theme: 'light' }));
    Settings.useFile(file);
    expect(Settings.get('channel')).toBe('stable');
    expect(Settings.get('theme')).toBe('light');
  });

  it('reports environment variables that decide a setting', () => {
    process.env.DO_NOT_TRACK = '1';
    expect(Settings.effective('usage-stats')).toEqual({ overriddenBy: 'DO_NOT_TRACK', value: 'off' });
    expect(Settings.effective('template-stats')).toEqual({ overriddenBy: 'DO_NOT_TRACK', value: 'off' });
    expect(Settings.effective('sudo-password')).toEqual({ value: 'once' });
  });

  it('puts every setting in a section, with its default among its options', () => {
    for (const definition of Settings.definitions) {
      expect(SECTIONS).toContain(definition.section);
      expect(definition.options.map((o) => o.value)).toContain(definition.default);
    }
  });

  describe('what they change', () => {
    afterEach(() => {
      ctx.previewsCommands = false;
      VerbosityLevel.set(0);
    });

    it('decides which commands are printed when the progress view previews them', () => {
      ctx.previewsCommands = true;
      const prints = () => [ctx.printsCommand(false), ctx.printsCommand(true)];

      expect(prints()).toEqual([false, true]);
      Settings.set('command-output', 'preview');
      expect(prints()).toEqual([false, false]);
      Settings.set('command-output', 'commands');
      expect(prints()).toEqual([true, true]);
      Settings.set('command-output', 'verbose');
      expect(prints()).toEqual([true, true]);

      // Without a preview every command is printed, and --verbose prints them all
      Settings.set('command-output', 'preview');
      ctx.previewsCommands = false;
      expect(prints()).toEqual([true, true]);
      ctx.previewsCommands = true;
      VerbosityLevel.set(3);
      expect(prints()).toEqual([true, true]);
    });

    it('sets the theme unless CODIFY_THEME does', () => {
      Settings.set('theme', 'light');
      expect(isLightBackground({})).toBe(true);
      expect(isLightBackground({ CODIFY_THEME: 'dark' })).toBe(false);
      Settings.set('theme', 'auto');
      expect(isLightBackground({ COLORFGBG: '0;15' })).toBe(true);
    });

    it('keeps answers for the chosen number of days', () => {
      expect(rememberForMs()).toBe(3 * 24 * 60 * 60 * 1000);
      Settings.set('remember-answers', '7d');
      expect(rememberForMs()).toBe(7 * 24 * 60 * 60 * 1000);
      Settings.set('remember-answers', 'off');
      expect(rememberForMs()).toBe(0);
    });
  });
});
