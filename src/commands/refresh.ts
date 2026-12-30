import fs from 'node:fs/promises';

import { BaseCommand, pathFlag } from '../common/base-command.js';
import { Shell, ShellUtils } from '../utils/shell.js';
import { RefreshOrchestrator } from '../orchestrators/refresh.js';
import { loadRunValues, varFlag } from '../common/variable-flags.js';

export default class Refresh extends BaseCommand {
  static strict = false;
  static summary = 'Update a codify file with what is on this machine now.';

  static override description = `Codify reads the current values of the resources your codify file declares and writes them back to the file, keeping its formatting and the \${{ }} references to variables. Nothing on this machine changes.

Name resource types to refresh only those (ex: codify refresh homebrew nvm). With no argument, every resource in the file is refreshed.

For more information, visit: https://codifycli.com/docs/commands/refresh`;

  static override examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> homebrew nvm',
    '<%= config.bin %> <%= command.id %> --path ~/dotfiles',
  ]

  static flags = {
    'var': varFlag,
    path: pathFlag('The folder (or codify file) to update. Defaults to the current folder.'),
  }

  public async run(): Promise<void> {
    const { raw, flags } = await this.parse(Refresh)

    const resolvedPath = flags.path ?? '.';

    const args = raw
      .filter((r) => r.type === 'arg')
      .map((r) => r.input);

    const cleanedArgs = await this.cleanupZshStarExpansion(args);

    const outcome = await RefreshOrchestrator.run({
      // Values of variables, and the document and approved secrets of runs started from the dashboard
      ...(await loadRunValues(flags)),
      verbosityLevel: flags.debug ? 3 : 0,
      typeIds: cleanedArgs,
      path: resolvedPath,
      secureMode: (flags as { secure?: boolean }).secure,
    }, this.reporter)

    await this.trackCompleted(outcome);
    process.exit(0)
  }

  private async cleanupZshStarExpansion(args: string[]): Promise<string[]> {
    const combinedArgs = args.join(' ');
    const zshStarExpansion = (ShellUtils.getShell() === Shell.ZSH)
      ? (await fs.readdir(process.cwd())).filter((name) => !name.startsWith('.')).join(' ')
      : ''

    // Only zsh expands *: replaceAll with an empty string would put a * between every character (bash, fish)
    return (zshStarExpansion ? combinedArgs.replaceAll(zshStarExpansion, '*') : combinedArgs)
      .split(' ')
  }
}
