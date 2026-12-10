import { chalk } from '../ui/palette.js';

import { BaseCommand } from '../common/base-command.js';
import { InitializeOrchestrator } from '../orchestrators/init.js';
import { Flags } from '@oclif/core';

export default class Init extends BaseCommand {
  static strict = false;

  static override summary = 'Start a codify file from what is installed on this machine.'

  static override description =
`Start a codify file from what is installed on this machine.

Codify looks at the tools, apps and settings installed here and
generates a codify file that declares them. By default, the new file
will be written to ${chalk.bold.bgMagenta(' ~/codify.jsonc ')}.

For more information, visit: https://codifycli.com/docs/commands/init`

  static baseFlags= {
    ...BaseCommand.baseFlags,
    includeSensitive: Flags.boolean({
      description: 'Include sensitive resources in the generated configs.',
    }),
    skipBanner: Flags.boolean({
      description: 'Skip the initial confirmation prompt.',
    }),
  }

  static override examples = [
    '<%= config.bin %> <%= command.id %>',
  ]

  public async run(): Promise<void> {
    const { flags } = await this.parse(Init)

    await InitializeOrchestrator.run({
      verbosityLevel: flags.debug ? 3 : 0,
      path: flags.path,
      includeSensitive: flags.includeSensitive,
      skipBanner: flags.skipBanner,
    },this.reporter);

    await this.trackCompleted('success');
    process.exit(0)
  }
}
