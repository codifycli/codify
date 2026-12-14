import { Args } from '@oclif/core';
import { BaseCommand, pathFlag } from '../common/base-command.js';
import { ValidateOrchestrator } from '../orchestrators/validate.js';
import { CodifyParser } from '../parser/index.js';

export default class Validate extends BaseCommand {
  static summary = 'Check a codify file for errors.';

  static description = `Checks that every resource type exists, runs on this OS and matches the schema of its plugin, without computing a plan or changing anything. FILE can be a codify file (codify.jsonc, codify.json, codify.json5 or codify.yaml) or a folder. With no argument, Codify checks the codify file in the current folder.

For more information, visit: https://codifycli.com/docs/commands/validate`;

  static flags = {
    path: pathFlag(),
  }

  static args = {
    file: Args.string({ description: 'A codify file or folder' }),
  }

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> ./my-setup.codify.jsonc',
    '<%= config.bin %> <%= command.id %> ~/dotfiles',
  ]

  async init(): Promise<void> {
    console.log('Running Codify validate...')
    return super.init();
  }

  public async run(): Promise<void> {
    const { flags, args } = await this.parse(Validate)

    if (flags.path && args.file) {
      throw new Error('Cannot specify both --path and path argument');
    }

    await ValidateOrchestrator.run({
      path: flags.path ?? args.file,
    }, this.reporter)

    await CodifyParser.parse(flags.path ?? args.file ?? '.');

    await this.trackCompleted('success');
    process.exit(0);
  }
}
