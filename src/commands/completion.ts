import { Command, Flags } from '@oclif/core';
import os from 'node:os';
import readline from 'node:readline/promises';

import { describeAge, readListsStatus, refreshLists } from '../completion/lists.js';
import { completionModel } from '../completion/scripts.js';
import {
  type CompletionShell,
  completionShell,
  currentShellName,
  hasBashCompletion,
  installCompletion,
  isInstalled,
  loginShellName,
  rcBlock,
  shellPaths,
  uninstallCompletion,
} from '../completion/setup.js';
import { chalk } from '../ui/palette.js';

export default class CompletionCommand extends Command {
  static summary = 'Turn on Tab completion for codify commands, resource types and templates.';

  static description = `Completes codify commands and flags in zsh, bash, fish and PowerShell, and resource types and template names after install, uninstall and run. Pressing Tab only reads local files, so it's instant.

The --install flag writes a completion script for your shell (for zsh it also adds 2 lines to ~/.zshrc, for PowerShell a line to your profile) and saves the lists of resource types and templates in ~/.cache/codify/completions. Codify refreshes them in the background once a day. The --uninstall flag removes all of it, and codify settings has the same buttons.

For more information, visit: https://codifycli.com/docs/commands/completion`;

  static flags = {
    ask: Flags.boolean({ dependsOn: ['install'], description: 'Ask before installing (the installer uses it)', hidden: true }),
    install: Flags.boolean({ description: 'Install Tab completion for your shell.', exclusive: ['uninstall', 'refresh'] }),
    quiet: Flags.boolean({ description: 'Print nothing (background refresh)', hidden: true }),
    refresh: Flags.boolean({ description: 'Fetch the latest resource types and templates now.', exclusive: ['install', 'uninstall'] }),
    shell: Flags.string({ description: 'The shell to set up. Defaults to the shell you run codify from.', options: ['zsh', 'bash', 'fish', 'powershell'] }),
    uninstall: Flags.boolean({ description: 'Remove Tab completion for your shell.', exclusive: ['install', 'refresh'] }),
  };

  static examples = [
    '<%= config.bin %> <%= command.id %> --install',
    '<%= config.bin %> <%= command.id %> --install --shell fish',
    '<%= config.bin %> <%= command.id %> --refresh',
    '<%= config.bin %> <%= command.id %> --uninstall',
  ];

  async run(): Promise<void> {
    const { flags } = await this.parse(CompletionCommand);

    if (flags.refresh) {
      try {
        const status = await refreshLists();
        if (!flags.quiet) this.log(`${chalk.green('✔')} ${status.resources} resources · ${status.templates} templates`);
      } catch (error) {
        if (!flags.quiet) this.error(`Couldn't fetch the lists: ${(error as Error).message}`);
      }

      return;
    }

    // The installer runs in bash, whatever the user's shell is: it asks about the login shell
    const name = flags.shell ?? (flags.ask ? loginShellName() : await currentShellName());
    const shell = completionShell(name);
    if (!shell) {
      this.log(`Codify can add Tab completion to zsh, bash, fish and PowerShell${name ? `, not ${name}` : ''}. Run codify completion --install --shell <shell> to set one of them up.`);
      return;
    }

    if (flags.install) {
      if (flags.ask && !(await this.confirm(shell))) {
        this.log(`Turn it on any time with ${chalk.bold('codify completion --install')}.`);
        return;
      }

      await this.install(shell);
      return;
    }

    if (flags.uninstall) {
      const removed = await uninstallCompletion(shell);
      if (removed.length === 0) this.log(`Tab completion isn't installed for ${shell}.`);
      for (const line of removed) this.log(`${chalk.green('✔')} ${line}`);
      return;
    }

    await this.status(shell);
  }

  private async install(shell: CompletionShell): Promise<void> {
    const result = await installCompletion(shell, completionModel(this.config.commands), this.config.version);
    for (const change of result.changes) {
      this.log(`${chalk.green('✔')} ${change}`);
      if (change.startsWith('Added to') && result.rcLines) {
        for (const line of result.rcLines) this.log(`    ${chalk.dim(line)}`);
      }
    }

    if (result.warning) {
      this.log(chalk.yellow(result.warning));
    }

    if (result.lists) {
      this.log(`${chalk.green('✔')} Saved ${result.lists.resources} resources and ${result.lists.templates} templates`);
    } else {
      this.log(chalk.yellow(`Couldn't fetch the resource types and templates (${result.listsError}). Commands complete now, the rest after the next refresh.`));
    }

    this.log('Open a new terminal to use it.');
  }

  /** Before the installer installs: what will change, and Enter (yes) or n. Without a terminal it skips. */
  private async confirm(shell: CompletionShell): Promise<boolean> {
    if (!process.stdin.isTTY) return false;

    const { rc, script } = shellPaths(shell);
    const tilde = (file: string) => file.replace(os.homedir(), '~');
    const lines = rcBlock(shell, script, hasBashCompletion());
    const what = rc && lines
      ? `This adds ${lines.length} line${lines.length === 1 ? '' : 's'} to ${tilde(rc)} and saves the list of resources and templates in ~/.cache/codify.`
      : `This adds a file to ${tilde(script)} and saves the list of resources and templates in ~/.cache/codify. Your shell config isn't changed.`;

    const prompt = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      const answer = await prompt.question(`\nTurn on Tab completion for codify commands, resource types and templates in ${shell}?\n${chalk.dim(what)} ${chalk.bold('[Y/n]')} `);
      return !/^n/i.test(answer.trim());
    } finally {
      prompt.close();
    }
  }

  private async status(shell: CompletionShell): Promise<void> {
    if (!isInstalled(shell)) {
      this.log(`Tab completion is off for ${shell}. Turn it on with ${chalk.bold('codify completion --install')}.`);
      return;
    }

    const lists = await readListsStatus();
    this.log(`Tab completion is on for ${shell}. Lists updated ${describeAge(lists.updatedAt)}: ${lists.resources} resources · ${lists.templates} templates.`);
  }
}
