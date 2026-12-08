import { Console } from 'node:console';
import { stripVTControlCharacters } from 'node:util';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Settings } from '../../src/settings/settings.js';
import { SettingsScreen } from '../../src/ui/components/settings/settings-screen.js';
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
});
