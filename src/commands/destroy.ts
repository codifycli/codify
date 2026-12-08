import { Flags } from '@oclif/core';
import chalk from 'chalk';

import { BaseCommand } from '../common/base-command.js';
import { DestroyOrchestrator } from '../orchestrators/destroy.js';
import { autoApproveAllFlag, isAutoApproveAll } from '../common/approval-flags.js';
import { loadRunValues, varFlag } from '../common/variable-flags.js';

export default class Destroy extends BaseCommand {
  static aliases = ['uninstall'];
  static strict = false;
  static description =
`Use Codify to uninstall a supported package or setting on the system.

This command will only work for resources with Codify support. This command
can work with or without a codify.jsonc file. 

${chalk.bold('Modes:')}
 • If a codify.jsonc file exists, destroy the resource specified in the Codify.jsonc file
with a matching type. 
 • If a codify.jsonc file doesn't exist, additional information may be asked to identify
the specific resource to destroy.
 • Templates (ex: ${chalk.bold('codify destroy @codify/python')}) destroy every resource of the
template. The answers given to its variables during the last apply (3 days) are the defaults.

For more information, visit: https://codifycli.com/docs/commands/destory`

  static examples = [
    '<%= config.bin %> <%= command.id %> homebrew nvm',
    '<%= config.bin %> <%= command.id %> homebrew nvm --path=~',
    '<%= config.bin %> <%= command.id %> <template name>',
    '<%= config.bin %> <%= command.id %>',
  ]

  static flags = {
    'var': varFlag,
    'sudoPassword': Flags.string({
      optional: true,
      description: 'Automatically use this password for any handlers that require elevated permissions.',
      char: 'S',
      helpValue: '<password>'
    }),
    'yes': Flags.boolean({
      description: 'Automatically approve the destroy without prompting for confirmation.',
      char: 'y',
      default: false,
    }),
    'auto-approve-all': autoApproveAllFlag,
    'verbose': Flags.boolean({
      char: 'v',
      description: 'Print plugin output (stdout/stderr) to the terminal.',
    }),
    'allow-sleep': Flags.boolean({
      description: 'Allow the system to sleep during destroy operations.',
      default: false,
    }),
  }

  public async run(): Promise<void> {
    const { flags, raw } = await this.parse(Destroy)

    const args = raw
      .filter((r) => r.type === 'arg')
      .map((r) => r.input);

    const status = await DestroyOrchestrator.run({
      // Values of variables, and the document and approved secrets of runs started from the dashboard
      ...(await loadRunValues(flags)),
      rememberAnswers: true,
      offerDiagnosis: true,
      verbosityLevel: flags.debug || flags.verbose ? 3 : 0,
      typeIds: args,
      path: flags.path,
      autoApprove: flags.yes,
      autoApproveAll: isAutoApproveAll(flags, raw),
      allowSleep: flags['allow-sleep'],
    }, this.reporter)

    await this.trackCompleted(
      status === 'failed' ? 'failed' : status === 'declined' ? 'cancelled' : status === 'no-changes' ? 'no_changes' : 'success'
    );
    process.exit(status === 'failed' ? 1 : 0);
  }
}
