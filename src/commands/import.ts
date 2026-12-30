import { Flags } from '@oclif/core';
import fs from 'node:fs/promises';

import { BaseCommand, pathFlag } from '../common/base-command.js';
import { ImportOrchestrator } from '../orchestrators/import.js';
import { Shell, ShellUtils } from '../utils/shell.js';
import { loadRunValues, varFlag } from '../common/variable-flags.js';

export default class Import extends BaseCommand {
  static strict = false;
  static summary = 'Add what is installed on this machine to a codify file.';

  static override description = `Name the resource types to import (ex: codify import nvm homebrew), or match several with * and ? (ex: codify import 'asdf*'). With no argument, Codify imports every supported resource it finds on this machine. It asks you when it needs more details to find a resource.

Codify then asks where to save the result: in your existing codify file, in a new file, or nowhere (it is only printed). New resources are added to the existing file without changing its formatting. Pass --updateExisting to skip the question and update the existing file.

For more information, visit: https://codifycli.com/docs/commands/import`;

  static override examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> homebrew nvm asdf',
    '<%= config.bin %> <%= command.id %> \'asdf*\'',
    '<%= config.bin %> <%= command.id %> git-repository --path ~/dotfiles',
  ]

  static override flags = {
    'var': varFlag,
    path: pathFlag('The folder (or codify file) to add to. Defaults to the current folder.'),
    'updateExisting': Flags.boolean({
      description: 'Update the existing codify file without asking where to save.',
    }),
    'includeSensitive': Flags.boolean({
      description: 'With no argument, also import resources with sensitive values. Resources you name are always imported.',
    }),
  }

  public async run(): Promise<void> {
    const { raw, flags } = await this.parse(Import)
    const resolvedPath = flags.path ?? '.';

    const args = raw
      .filter((r) => r.type === 'arg')
      .map((r) => r.input);

    const cleanedArgs = await this.cleanupZshStarExpansion(args);

    const outcome = await ImportOrchestrator.run({
      // Values of variables, and the document and approved secrets of runs started from the dashboard
      ...(await loadRunValues(flags)),
      verbosityLevel: flags.debug ? 3 : 0,
      typeIds: cleanedArgs,
      path: resolvedPath,
      updateExisting: flags.updateExisting,
      includeSensitive: flags.includeSensitive,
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
