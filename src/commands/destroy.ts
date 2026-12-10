import { Args, Flags } from '@oclif/core';
import { chalk } from '../ui/palette.js';

import { autoApproveAllFlag, isAutoApproveAll } from '../common/approval-flags.js';
import { Settings } from '../settings/settings.js';
import { BaseCommand } from '../common/base-command.js';
import { fileArgument } from '../common/target-flags.js';
import { loadRunValues, varFlag } from '../common/variable-flags.js';
import { DestroyOrchestrator } from '../orchestrators/destroy.js';

/** The flags of `codify destroy` and `codify uninstall` */
export const sharedDestroyFlags = {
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
};

export default class Destroy extends BaseCommand {
  static description =
`Remove every resource a codify file declares.

The reverse of ${chalk.bold.bgMagenta(' codify apply ')}: resources are removed before the resources they depend on.
For package managers and version managers (ex: homebrew, nvm), you choose which of their
packages or versions to remove, or the resource itself. The plan is shown and has to be
approved before anything is removed.

The file can be a local file or directory, or the id of a setup on the Codify dashboard.
With no argument, the codify file in the current directory is used.

To remove a tool or a template without a codify file, use ${chalk.bold.bgMagenta(' codify uninstall ')}.

For more information, visit: https://codifycli.com/docs/commands/destroy`

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> ./my-setup.codify.jsonc',
    '<%= config.bin %> <%= command.id %> <document id>',
  ]

  static flags = sharedDestroyFlags;

  static args = {
    file: Args.string({ description: 'A codify file or directory, or a dashboard document id' }),
  }

  public async run(): Promise<void> {
    const { args, flags, raw } = await this.parse(Destroy)

    const status = await DestroyOrchestrator.run({
      // Values of variables, and the document and approved secrets of runs started from the dashboard
      ...(await loadRunValues(flags)),
      command: 'destroy',
      rememberAnswers: true,
      offerDiagnosis: true,
      verbosityLevel: flags.debug || flags.verbose ? 3 : 0,
      typeIds: [],
      path: fileArgument(flags, args.file),
      autoApprove: flags.yes,
      autoApproveAll: isAutoApproveAll(flags, raw),
      allowSleep: flags['allow-sleep'] || Settings.get('keep-awake') === 'off',
    }, this.reporter)

    await this.trackCompleted(
      status === 'failed' ? 'failed' : status === 'declined' ? 'cancelled' : status === 'no-changes' ? 'no_changes' : 'success'
    );
    process.exit(status === 'failed' ? 1 : 0);
  }
}
