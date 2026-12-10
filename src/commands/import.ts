import { Flags } from '@oclif/core';
import { chalk } from '../ui/palette.js';
import fs from 'node:fs/promises';

import { BaseCommand } from '../common/base-command.js';
import { ImportOrchestrator } from '../orchestrators/import.js';
import { Shell, ShellUtils } from '../utils/shell.js';
import { loadRunValues, varFlag } from '../common/variable-flags.js';

export default class Import extends BaseCommand {
  static strict = false;
  static override description =
`Generate Codify configurations from already installed programs / applications. 

Two modes are available:
1. ${chalk.bold('No args:')} If no args are specified will attempt to import all supported resources.
2. ${chalk.bold('With args:')} Specify specific resources to import using arguments. Wild card matching is supported 
using '*' and '?' (${chalk.italic('Note: in zsh * expands to the current dir and needs to be escaped using \\* or \'*\'')}). 
A prompt will be shown if more information is required to complete the import.

Use a space-separated list of arguments to specify the resource types to import. 

${chalk.underline('Examples:')} 
codify import nvm asdf*
codify import

The results can be saved in one of three ways:
  a. To an existing *.codify.jsonc file
  b. To a new file
  c. Printed to the console only
  
Codify will attempt to smartly insert new configurations while preserving existing spacing and formatting.

For more information, visit: https://codifycli.com/docs/commands/import`

  static override examples = [
    '<%= config.bin %> <%= command.id %> homebrew nvm asdf',
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> git-clone --path ../my/other/folder',
    '<%= config.bin %> <%= command.id %> \\*'
  ]

  static override flags = {
    'var': varFlag,
    'updateExisting': Flags.boolean({
      description: 'Force the CLI to try to update an existing file instead of prompting the user with the option of creating a new file',
    }),
    'includeSensitive': Flags.boolean({
      description: 'Allow the import of resources with sensitive parameters. This only applies when a resource id hasn\'t been explicitly included. Otherwise, this parameter will be ignored.',
    }),
  }

  public async run(): Promise<void> {
    const { raw, flags } = await this.parse(Import)
    const resolvedPath = flags.path ?? '.';

    const args = raw
      .filter((r) => r.type === 'arg')
      .map((r) => r.input);

    const cleanedArgs = await this.cleanupZshStarExpansion(args);

    await ImportOrchestrator.run({
      // Values of variables, and the document and approved secrets of runs started from the dashboard
      ...(await loadRunValues(flags)),
      verbosityLevel: flags.debug ? 3 : 0,
      typeIds: cleanedArgs,
      path: resolvedPath,
      updateExisting: flags.updateExisting,
      includeSensitive: flags.includeSensitive,
    }, this.reporter)

    await this.trackCompleted('success');
    process.exit(0)
  }

  private async cleanupZshStarExpansion(args: string[]): Promise<string[]> {
    const combinedArgs = args.join(' ');
    const zshStarExpansion = (ShellUtils.getShell() === Shell.ZSH)
      ? (await fs.readdir(process.cwd())).filter((name) => !name.startsWith('.')).join(' ')
      : ''

    return combinedArgs
      .replaceAll(zshStarExpansion, '*')
      .split(' ')
  }
}
