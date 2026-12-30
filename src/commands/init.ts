
import { BaseCommand, pathFlag } from '../common/base-command.js';
import { InitializeOrchestrator } from '../orchestrators/init.js';
import { Flags } from '@oclif/core';

export default class Init extends BaseCommand {
  static strict = false;

  static override summary = 'Start a codify file from what is installed on this machine.';

  static override description = `Codify scans this machine for the tools, apps and settings it supports, and you tick the ones to keep. It shows the new file and asks before saving it, to codify.jsonc in the current folder unless you pick another file (or pass --path).

Resources with sensitive values are left out unless you pass --includeSensitive. Once the file is saved, codify plan shows what applying it would change.

For more information, visit: https://codifycli.com/docs/commands/init`;

  static baseFlags= {
    ...BaseCommand.baseFlags,
    path: pathFlag('Where to save the new file: a file, or a folder for a codify.jsonc in it. Asked when not given.'),
    includeSensitive: Flags.boolean({
      description: 'Include resources with sensitive values, which are left out by default.',
    }),
    skipBanner: Flags.boolean({
      description: 'Skip the intro and its confirmation.',
    }),
  }

  static override examples = [
    '<%= config.bin %> <%= command.id %>',
  ]

  public async run(): Promise<void> {
    const { flags } = await this.parse(Init)

    const outcome = await InitializeOrchestrator.run({
      verbosityLevel: flags.debug ? 3 : 0,
      path: flags.path,
      includeSensitive: flags.includeSensitive,
      skipBanner: flags.skipBanner,
    },this.reporter);

    await this.trackCompleted(outcome);
    process.exit(0)
  }
}
