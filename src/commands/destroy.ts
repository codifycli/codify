import { Args, Flags } from '@oclif/core';

import { autoApproveAllFlag, isAutoApproveAll } from '../common/approval-flags.js';
import { Settings } from '../settings/settings.js';
import { BaseCommand, pathFlag } from '../common/base-command.js';
import { fileArgument } from '../common/target-flags.js';
import { loadRunValues, varFlag } from '../common/variable-flags.js';
import { DestroyOrchestrator } from '../orchestrators/destroy.js';
import { RunRecorder } from '../runs/last-run.js';

/** The flags of `codify destroy` and `codify uninstall` */
export const sharedDestroyFlags = {
  'var': varFlag,
  'sudoPassword': Flags.string({
    optional: true,
    description: 'Use this sudo password for commands that need root, instead of asking.',
    char: 'S',
    helpValue: '<password>'
  }),
  'yes': Flags.boolean({
    description: 'Approve the removal without asking. Commands from templates still ask (see --auto-approve-all).',
    char: 'y',
    default: false,
  }),
  'auto-approve-all': autoApproveAllFlag,
  'verbose': Flags.boolean({
    char: 'v',
    description: 'Show all the output of the commands Codify runs, not only the last lines.',
  }),
  'allow-sleep': Flags.boolean({
    description: 'Let the computer sleep while Codify runs. It stays awake by default (see the keep-awake setting).',
    default: false,
  }),
};

export default class Destroy extends BaseCommand {
  static summary = 'Remove everything a codify file declares.';

  static description = `The reverse of codify apply: resources are removed before the resources they depend on. For package managers and version managers (ex: homebrew, nvm), you choose which packages or versions to remove, or the resource itself. Nothing is removed until you approve the plan.

FILE can be a codify file, a folder or the id of a setup on the Codify dashboard. With no argument, Codify uses the codify file in the current folder. To remove a tool or a template without a codify file, use codify uninstall.

For more information, visit: https://codifycli.com/docs/commands/destroy`;

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> ./my-setup.codify.jsonc',
    '<%= config.bin %> <%= command.id %> <document id>',
  ]

  static flags = { ...sharedDestroyFlags, path: pathFlag() };

  static args = {
    file: Args.string({ description: 'A codify file or folder, or the id of a setup on the Codify dashboard' }),
  }

  public async run(): Promise<void> {
    const { args, flags, raw } = await this.parse(Destroy)

    const status = await DestroyOrchestrator.run({
      // Values of variables, and the document and approved secrets of runs started from the dashboard
      ...(await loadRunValues(flags)),
      command: 'destroy',
      recorder: new RunRecorder(),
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
