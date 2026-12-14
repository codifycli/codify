import { Args, Command } from '@oclif/core';
import { chalk } from '../ui/palette.js';
import { render } from 'ink';
import os from 'node:os';
import React from 'react';

import { SECTIONS, type SettingKey, Settings } from '../settings/settings.js';
import { SettingsScreen } from '../ui/components/settings/settings-screen.js';
import type { CompletionControls } from '../ui/components/settings/completion-section.js';
import { readListsStatus, refreshLists } from '../completion/lists.js';
import { completionModel } from '../completion/scripts.js';
import { completionShell, currentShellName, installCompletion, isInstalled, uninstallCompletion } from '../completion/setup.js';

type SettingsJson = Record<string, { overriddenBy?: string; value: string }>;

export default class SettingsCommand extends Command {
  static summary = 'Change how Codify asks, shows output and updates.';

  static description = `Change how Codify asks for your sudo password, what it shows while commands run, whether it sends anonymous stats, how it updates and more. Settings are saved in ~/.codify/settings.json.

In a terminal, codify settings opens a page to change them; without one, it lists them. Use get and set to read or change one setting, for scripts and dotfiles. Flags such as --verbose and --allow-sleep still decide for a single run, and environment variables such as DO_NOT_TRACK take precedence over the settings.

For more information, visit: https://codifycli.com/docs/commands/settings`;

  static args = {
    action: Args.string({ description: 'get or set one setting', options: ['get', 'set'], required: false }),
    key: Args.string({ description: 'The setting, ex: sudo-password', required: false }),
    value: Args.string({ description: 'The new value (for set)', required: false }),
  };

  static enableJsonFlag = true;

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> set sudo-password every-time',
    '<%= config.bin %> <%= command.id %> get channel',
    '<%= config.bin %> <%= command.id %> --json',
  ];

  async run(): Promise<SettingsJson | string | void> {
    const { args, flags } = await this.parse(SettingsCommand);

    if (args.action === 'get') {
      const key = this.requireKey(args.key);
      const { value } = Settings.effective(key);
      if (!flags.json) this.log(value);
      return value;
    }

    if (args.action === 'set') {
      const key = this.requireKey(args.key);
      if (args.value === undefined) {
        this.error(`Give a value: ${Settings.definition(key)!.options.map((o) => o.value).join(', ')}`);
      }

      try {
        Settings.set(key, args.value);
      } catch (error) {
        this.error((error as Error).message);
      }

      const { overriddenBy, value } = Settings.effective(key);
      if (!flags.json) {
        this.log(`${chalk.green('✔')} ${Settings.definition(key)!.label}: ${Settings.label(key, Settings.get(key))}`);
        if (overriddenBy) this.log(chalk.yellow(`${overriddenBy} is set in your environment, so it decides this setting (${value}).`));
        if (key === 'channel') this.log('Run codify update to switch now.');
      }

      return Settings.get(key);
    }

    if (flags.json) {
      return Object.fromEntries(Settings.definitions.map((d) => [d.key, Settings.effective(d.key as SettingKey)]));
    }

    if (process.stdin.isTTY && process.stdout.isTTY) {
      await this.showPage();
      return;
    }

    this.log(SettingsCommand.list());
  }

  /** The settings as text: by section, the key, the value and the allowed values (or the override) */
  static list(): string {
    const keyWidth = Math.max(...Settings.definitions.map((d) => d.key.length)) + 4;
    const valueWidth = Math.max(...Settings.definitions.flatMap((d) => d.options.map((o) => o.value.length))) + 4;
    const lines: string[] = [];
    for (const section of SECTIONS) {
      lines.push(chalk.bold(section));
      for (const definition of Settings.definitions.filter((d) => d.section === section)) {
        const { overriddenBy, value } = Settings.effective(definition.key as SettingKey);
        const note = overriddenBy
          ? chalk.yellow(`set by ${overriddenBy}`)
          : chalk.dim(definition.options.map((o) => o.value).join(' | '));
        lines.push(`  ${definition.key.padEnd(keyWidth)}${value.padEnd(valueWidth)}${note}`);
      }
    }

    return lines.join('\n');
  }

  /** The Tab completion buttons, for the shell codify settings runs in */
  private async completionControls(): Promise<CompletionControls> {
    const name = await currentShellName();
    const shell = completionShell(name);
    return {
      install: () => installCompletion(shell!, completionModel(this.config.commands), this.config.version),
      installed: () => (shell ? isInstalled(shell) : false),
      lists: () => readListsStatus(),
      refresh: () => refreshLists(),
      shell: name,
      supported: shell !== null,
      uninstall: () => uninstallCompletion(shell!),
    };
  }

  private requireKey(key: string | undefined): SettingKey {
    if (!key || !Settings.definition(key)) {
      this.error(`${key ? `Unknown setting "${key}". ` : 'Name a setting. '}Settings: ${Settings.definitions.map((d) => d.key).join(', ')}`);
    }

    return key as SettingKey;
  }

  private async showPage(): Promise<void> {
    const filePath = (Settings.filePath() ?? '').replace(os.homedir(), '~');
    const before = new Map(Settings.definitions.map((d) => [d.key, Settings.get(d.key as SettingKey)]));
    const completion = await this.completionControls();
    const completionBefore = completion.installed();
    // On the alternate screen, like less or fzf: closing the page brings back the terminal as it was
    const app = render(React.createElement(SettingsScreen, { completion, filePath }), { alternateScreen: true, exitOnCtrlC: false });
    await app.waitUntilExit();

    const completionAfter = completion.installed();
    if (completionAfter !== completionBefore) {
      console.log(`${chalk.green('✔')} Tab completion: ${completionAfter ? `on for ${completion.shell}. Open a new terminal to use it.` : 'off'}`);
    }

    // The page is gone with the screen: say what changed
    for (const definition of Settings.definitions) {
      const value = Settings.get(definition.key as SettingKey);
      if (value !== before.get(definition.key)) {
        const option = definition.options.find((o) => o.value === value);
        console.log(`${chalk.green('✔')} ${definition.label}: ${option?.label ?? value}`);
      }
    }
  }
}
