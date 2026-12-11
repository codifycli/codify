import { Console } from 'node:console';
import { stripVTControlCharacters } from 'node:util';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Settings } from '../../src/settings/settings.js';
import type { CompletionControls } from '../../src/ui/components/settings/completion-section.js';
import { SettingsScreen, settingsWindow } from '../../src/ui/components/settings/settings-screen.js';
import { cleanup, render } from '../utils/helpers/ink-testing-library.js';

if (!console.Console) {
  // @ts-expect-error - Polyfilling console.Console for test environment (required by patch-console/Ink)
  console.Console = Console;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));
const DOWN = '\u001B[B';
const RIGHT = '\u001B[C';
const LEFT = '\u001B[D';

describe('SettingsScreen', () => {
  const env = { ...process.env };

  beforeEach(() => {
    Settings.useFile(undefined);
  });

  afterEach(() => {
    cleanup();
    process.env = { ...env };
  });

  it('scrolls in a short terminal, keeping the title, the focused row and its section in view', async () => {
    const { lastFrame, stdin } = render(<SettingsScreen columns={110} filePath="settings.json" onChange={vi.fn()} rows={16} />);
    let frame = stripVTControlCharacters(lastFrame()!);
    expect(frame).toContain('Settings  settings.json');
    expect(frame).toContain('❯ Sudo password');
    expect(frame).toMatch(/↓ \d+ more/);
    expect(frame).not.toMatch(/↑ \d+ more/);
    expect(frame).toContain('● Ask once per run');
    expect(frame).not.toContain(' Apply ');
    expect(frame.split('\n').length).toBeLessThanOrEqual(16);

    for (let i = 0; i < Settings.definitions.length - 1; i++) {
      stdin.write(DOWN);
      // eslint-disable-next-line no-await-in-loop
      await tick();
    }

    frame = stripVTControlCharacters(lastFrame()!);
    expect(frame).toContain('Settings  settings.json');
    expect(frame).toContain(' Apply ');
    expect(frame).toMatch(/❯ Remember answers/);
    expect(frame).toMatch(/↑ \d+ more/);
    expect(frame).not.toContain(' Security ');
    expect(frame.split('\n').length).toBeLessThanOrEqual(16);
  });

  describe('settingsWindow', () => {
    // Two sections of three settings, a blank row between them: 0 A, 1-3, 4 blank, 5 B, 6-8
    const lines = [
      { key: 'A', node: null, section: true }, { key: 'a1', node: null }, { key: 'a2', node: null }, { key: 'a3', node: null },
      { key: 'gap', node: null },
      { key: 'B', node: null, section: true }, { key: 'b1', node: null }, { key: 'b2', node: null }, { key: 'b3', node: null },
    ];

    it('shows everything when it fits', () => {
      expect(settingsWindow(lines, 6, 9)).toEqual({ end: 9, start: 0 });
    });

    it('starts at the top, with the row of the missing "more" line given to the list', () => {
      expect(settingsWindow(lines, 1, 7)).toEqual({ end: 6, start: 0 });
    });

    it('shows the whole section of the focused row, down to the end', () => {
      expect(settingsWindow(lines, 7, 7)).toEqual({ end: 9, start: 3 });
    });

    it('centers on the focused row when its section is taller than the window', () => {
      const long = [{ key: 'A', node: null, section: true }, ...Array.from({ length: 20 }, (_, i) => ({ key: `a${i}`, node: null }))];
      expect(settingsWindow(long, 11, 8)).toEqual({ end: 14, start: 8 });
    });
  });

  it('lists the settings by section with the focused one explained in the panel', () => {
    const { lastFrame } = render(<SettingsScreen columns={100} filePath="~/.codify/settings.json" onChange={vi.fn()} />);
    const frame = stripVTControlCharacters(lastFrame()!);

    expect(frame).toContain('Settings  ~/.codify/settings.json');
    for (const section of ['Security', 'Output', 'Privacy', 'Updates', 'Apply']) expect(frame).toContain(` ${section} `);
    expect(frame).toMatch(/❯ Sudo password +‹ Ask once per run ›/);
    expect(frame).toContain('Ask before every command that runs as');
  });

  it('saves a change right away and says so', async () => {
    const onChange = vi.fn();
    const { lastFrame, stdin } = render(<SettingsScreen columns={100} filePath="settings.json" onChange={onChange} />);

    await tick();
    stdin.write(DOWN);
    await tick();
    stdin.write(DOWN);
    await tick();
    stdin.write(LEFT);
    await tick();

    expect(onChange).toHaveBeenCalledWith('command-output', 'preview');
    const frame = stripVTControlCharacters(lastFrame()!);
    expect(frame).toMatch(/❯ Command output +‹ Preview only ›/);
    expect(frame).toContain('Saved Command output: Preview only');

    // The first option can't go further left
    stdin.write(LEFT);
    await tick();
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('names the environment variable that decides a setting', async () => {
    process.env.DO_NOT_TRACK = '1';
    const { lastFrame, stdin } = render(<SettingsScreen columns={100} filePath="settings.json" onChange={vi.fn()} />);

    await tick();
    for (let i = 0; i < 4; i++) {
      stdin.write(DOWN);
      await tick();
    }

    const frame = stripVTControlCharacters(lastFrame()!);
    expect(frame).toMatch(/❯ Usage stats +‹ On › +off: DO_NOT_TRACK/);
    expect(frame).toContain('DO_NOT_TRACK is set in your environment');
    stdin.write(RIGHT);
  });

  describe('Tab completion', () => {
    const ENTER = '\r';

    function controls(overrides: Partial<CompletionControls> = {}): CompletionControls & { calls: string[] } {
      const calls: string[] = [];
      let installed = false;
      return {
        calls,
        async install() {
          calls.push('install');
          installed = true;
          return { changes: ['Wrote ~/.codify/completions/_codify', 'Added to ~/.zshrc:'], lists: { resources: 144, templates: 42, updatedAt: new Date() }, rcLines: ['fpath=(~/.codify/completions $fpath)'] };
        },
        installed: () => installed,
        lists: async () => ({ resources: 0, templates: 0, updatedAt: undefined }),
        async refresh() {
          calls.push('refresh');
          return { resources: 145, templates: 42, updatedAt: new Date() };
        },
        shell: 'zsh',
        supported: true,
        async uninstall() {
          calls.push('uninstall');
          installed = false;
          return ['Removed ~/.codify/completions/_codify'];
        },
        ...overrides,
      };
    }

    async function goToButtons(stdin: { write: (data: string) => void }, count = Settings.definitions.length) {
      for (let i = 0; i < count; i++) {
        stdin.write(DOWN);
        // eslint-disable-next-line no-await-in-loop
        await tick();
      }
    }

    it('shows the buttons after the settings, Refresh and Uninstall greyed out until installed', async () => {
      const completion = controls();
      const { lastFrame, stdin } = render(<SettingsScreen columns={110} completion={completion} filePath="settings.json" onChange={vi.fn()} />);
      await tick();
      await goToButtons(stdin);

      const frame = stripVTControlCharacters(lastFrame()!);
      expect(frame).toMatch(/Tab completion · zsh +off/);
      expect(frame).toMatch(/❯ +Install +Not installed/);
      expect(frame).toMatch(/Refresh +Install first/);
      expect(frame).toMatch(/Uninstall +Nothing to remove/);
      expect(frame).toContain('⏎ run');
      expect(frame).toContain('Turn on Tab completion for codify in zsh');

      // A greyed out button does nothing
      stdin.write(DOWN);
      await tick();
      stdin.write(ENTER);
      await tick();
      expect(completion.calls).toEqual([]);
    });

    it('installs with enter and shows what changed, then refreshes and uninstalls', async () => {
      const completion = controls();
      const { lastFrame, stdin } = render(<SettingsScreen columns={110} completion={completion} filePath="settings.json" onChange={vi.fn()} />);
      await tick();
      await goToButtons(stdin);

      stdin.write(ENTER);
      await tick();
      let frame = stripVTControlCharacters(lastFrame()!);
      expect(completion.calls).toEqual(['install']);
      expect(frame).toMatch(/Tab completion · zsh +on/);
      expect(frame).toContain('✔ Wrote ~/.codify/completions/_codify');
      expect(frame).toContain('fpath=(~/.codify/completions $fpath)');
      expect(frame).toContain('✔ Saved 144 resources and 42 templates');
      expect(frame).toMatch(/Reinstall +Installed/);

      stdin.write(DOWN);
      await tick();
      stdin.write(ENTER);
      await tick();
      frame = stripVTControlCharacters(lastFrame()!);
      expect(frame).toContain('✔ 145 resources (+1) · 42 templates');

      stdin.write(DOWN);
      await tick();
      stdin.write(ENTER);
      await tick();
      frame = stripVTControlCharacters(lastFrame()!);
      expect(completion.calls).toEqual(['install', 'refresh', 'uninstall']);
      expect(frame).toContain('✔ Removed ~/.codify/completions/_codify');
      expect(frame).toMatch(/Tab completion · zsh +off/);
    });

    it("says when the shell is one Codify can't complete in", async () => {
      const completion = controls({ shell: 'nu', supported: false });
      const { lastFrame, stdin } = render(<SettingsScreen columns={110} completion={completion} filePath="settings.json" onChange={vi.fn()} />);
      await tick();
      await goToButtons(stdin);

      const frame = stripVTControlCharacters(lastFrame()!);
      expect(frame).toMatch(/Tab completion · nu +not available/);
      expect(frame).toMatch(/Install +Not available in nu/);
      expect(frame).toContain('Codify can add Tab completion');
      stdin.write(ENTER);
      await tick();
      expect(completion.calls).toEqual([]);
    });
  });
});
