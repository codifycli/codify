import { Args } from '@oclif/core';
import { chalk } from '../ui/palette.js';

import { autoApproveAllFlag } from '../common/approval-flags.js';
import { BaseCommand } from '../common/base-command.js';
import { MissingParametersResolver } from '../common/resolve-missing-parameters.js';
import { fileArgument } from '../common/target-flags.js';
import { loadRunValues, varFlag } from '../common/variable-flags.js';
import { PlanOrchestrator } from '../orchestrators/plan.js';

export default class Plan extends BaseCommand {
  static description =
`Generate an execution plan to apply changes from a codify.jsonc file.
 
This plan lists all the changes Codify needs to make to apply the codify.jsonc file.
The plan will not be executed. Behind the scenes, Codify performs a refresh scan to 
determine the current configuration and installed resources, then compares them with 
the desired configuration to compute the execution plan.

The file can be a local file or directory, or the id of a setup on the Codify dashboard.
With no argument, the codify file in the current directory is used.

For scripts: use ${chalk.bold.bgMagenta(' --output json ')} which will skip all prompts and print
 only the final result as a json.

For more information, visit: https://codifycli.com/docs/commands/plan`

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> -o json',
    '<%= config.bin %> <%= command.id %> ../',
    '<%= config.bin %> <%= command.id %> ./my-setup.codify.jsonc',
  ]

  static flags = {
    'var': varFlag,
    'auto-approve-all': autoApproveAllFlag,
  }

  static args = {
    file: Args.string({ description: 'A codify file or directory, or a dashboard document id' }),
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
