import { Args } from '@oclif/core';

import { isAutoApproveAll } from '../common/approval-flags.js';
import { Settings } from '../settings/settings.js';
import { BaseCommand, pathFlag } from '../common/base-command.js';
import { loadRunValues } from '../common/variable-flags.js';
import { DestroyOrchestrator } from '../orchestrators/destroy.js';
import { sharedDestroyFlags } from './destroy.js';
import { RunRecorder } from '../runs/last-run.js';

export default class Uninstall extends BaseCommand {
  // Any number of resource types and templates can be passed
  static strict = false;
  static summary = 'Remove tools, apps, settings and templates.';
  static description = `Each argument is a resource type (ex: nvm, homebrew) or a template (ex: @codify/python-data). For package managers and version managers, you pick which packages or versions to remove, or the resource itself (ex: codify uninstall homebrew asks which formulae). For resources that can exist several times (ex: git repositories), Codify finds them on this machine and you pick the one to remove.

A template removes all of its resources. The answers you gave its variables when you installed it are the defaults, for as long as the remember-answers setting keeps them.

With no argument, Codify offers to scan this machine for what it can remove, then lists what it found so you can tick what to remove. Nothing is removed until you approve the plan. To remove everything a codify file declares, use codify destroy.

For more information, visit: https://codifycli.com/docs/commands/uninstall`;

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> nvm',
    '<%= config.bin %> <%= command.id %> homebrew pyenv',
    '<%= config.bin %> <%= command.id %> @codify/python-data',
  ]

  static flags = { ...sharedDestroyFlags, path: pathFlag('A codify file or folder with the values that identify what to remove. Defaults to the current folder.') };

  static args = {
    targets: Args.string({ description: 'Resource types and template names' }),
  }

  public async run(): Promise<void> {
    const { flags, raw } = await this.parse(Uninstall)

    const status = await DestroyOrchestrator.run({
      // Values of variables, and the document and approved secrets of runs started from the dashboard
      ...(await loadRunValues(flags)),
      command: 'uninstall',
      recorder: new RunRecorder(),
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
