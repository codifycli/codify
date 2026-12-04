import { Args } from '@oclif/core';
import { BaseCommand } from '../common/base-command.js';
import { ValidateOrchestrator } from '../orchestrators/validate.js';
import { CodifyParser } from '../parser/index.js';

export default class Validate extends BaseCommand {
  static description =
    `Validate a codify.jsonc/codify.json/codify.yaml file.
    
For more information, visit: https://codifycli.com/docs/commands/validate
`

  static flags = {}

  static args = {
    pathArgs: Args.string(),
  }

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> --path=../../import.codify.jsonc',
  ]

  async init(): Promise<void> {
    console.log('Running Codify validate...')
    return super.init();
  }

  public async run(): Promise<void> {
    const { flags, args } = await this.parse(Validate)

    if (flags.path && args.pathArgs) {
      throw new Error('Cannot specify both --path and path argument');
    }

    await ValidateOrchestrator.run({
      path: flags.path ?? args.pathArgs,
    }, this.reporter)

    await CodifyParser.parse(flags.path ?? args.pathArgs ?? '.');

    await this.trackCompleted('success');
    process.exit(0);
  }
}
