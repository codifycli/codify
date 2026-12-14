import { Args } from '@oclif/core';

import { autoApproveAllFlag } from '../common/approval-flags.js';
import { BaseCommand, pathFlag } from '../common/base-command.js';
import { MissingParametersResolver } from '../common/resolve-missing-parameters.js';
import { fileArgument } from '../common/target-flags.js';
import { loadRunValues, varFlag } from '../common/variable-flags.js';
import { PlanOrchestrator } from '../orchestrators/plan.js';

export default class Plan extends BaseCommand {
  static summary = 'Show what applying a codify file would change.';

  static description = `Codify reads the current state of every resource in the file and compares it with what the file declares. The plan lists what would be created, changed or removed, and nothing is applied. Use codify apply to make the changes.

FILE can be a codify file, a folder or the id of a setup on the Codify dashboard. With no argument, Codify uses the codify file in the current folder. For scripts, --output json skips every prompt and prints only the result as JSON.

For more information, visit: https://codifycli.com/docs/commands/plan`;

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> -o json',
    '<%= config.bin %> <%= command.id %> ../',
    '<%= config.bin %> <%= command.id %> ./my-setup.codify.jsonc',
  ]

  static flags = {
    'var': varFlag,
    path: pathFlag(),
    'auto-approve-all': autoApproveAllFlag,
  }

  static args = {
    file: Args.string({ description: 'A codify file or folder, or the id of a setup on the Codify dashboard' }),
  }

  async init(): Promise<void> {
    return super.init();
  }

  public async run(): Promise<void> {
    const { args, flags } = await this.parse(Plan)

    await PlanOrchestrator.run({
      verbosityLevel: flags.debug ? 3 : 0,
      path: fileArgument(flags, args.file),
      // No codify file here: the user can pick one of their setups (logged in, interactive only)
      offerBrowser: true,
      // No --secure flag is declared on plan (kept as before)
      secureMode: (flags as { secure?: boolean }).secure,
      autoApproveTemplateCommands: flags['auto-approve-all'],
      presetParameterValues: await MissingParametersResolver.loadPresetValues(),
      // Values of variables, and the document and approved secrets of runs started from the dashboard
      ...(await loadRunValues(flags)),
      rememberAnswers: true,
    }, this.reporter);

    await this.trackCompleted('success');
    process.exit(0);
  }
}
