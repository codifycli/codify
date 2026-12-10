import { Args } from '@oclif/core';
import { chalk } from '../ui/palette.js';

import { isAutoApproveAll } from '../common/approval-flags.js';
import { Settings } from '../settings/settings.js';
import { BaseCommand } from '../common/base-command.js';
import { loadRunValues } from '../common/variable-flags.js';
import { DestroyOrchestrator } from '../orchestrators/destroy.js';
import { sharedDestroyFlags } from './destroy.js';

export default class Uninstall extends BaseCommand {
  // Any number of resource types and templates can be passed
  static strict = false;
  static summary = 'Remove tools, apps, settings and templates.';
  static description =
`Remove tools, apps, settings and templates.

Each argument is a resource type (ex: nvm, homebrew) or a template (ex: @codify/python-data).
For package managers and version managers, you choose which of their packages or versions
to remove, or the resource itself (ex: ${chalk.bold('codify uninstall homebrew')} asks which formulae).
Resources that can exist several times (ex: git repositories) are found on the system and
you pick the one to remove. A template removes every resource of the template; the answers
given to its variables during the last install (3 days) are the defaults.

Without arguments, Codify asks to scan this machine for what it can remove, then lists
what it found with checkboxes (space ticks, enter confirms) and continues with the ticked ones.

The plan is shown and has to be approved before anything is removed. To remove everything a
codify file declares, use ${chalk.bold.bgMagenta(' codify destroy ')}.

For more information, visit: https://codifycli.com/docs/commands/uninstall`

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> nvm',
    '<%= config.bin %> <%= command.id %> homebrew pyenv',
    '<%= config.bin %> <%= command.id %> @codify/python-data',
  ]

  static flags = sharedDestroyFlags;

  static args = {
    targets: Args.string({ description: 'Resource types and template names' }),
  }

  public async run(): Promise<void> {
    const { flags, raw } = await this.parse(Uninstall)

    const status = await DestroyOrchestrator.run({
      // Values of variables, and the document and approved secrets of runs started from the dashboard
      ...(await loadRunValues(flags)),
      command: 'uninstall',
      rememberAnswers: true,
      offerDiagnosis: true,
      verbosityLevel: flags.debug || flags.verbose ? 3 : 0,
      typeIds: raw.filter((r) => r.type === 'arg').map((r) => r.input),
      // A codify file here (or at --path) gives the values that identify the resources
      path: flags.path,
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
