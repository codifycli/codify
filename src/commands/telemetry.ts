import { Args, Command } from '@oclif/core';
import chalk from 'chalk';

import { telemetry } from '../telemetry/telemetry.js';

export default class Telemetry extends Command {
  static description =
`Show or change whether Codify sends anonymous usage stats.

Codify sends which commands you run and how they end, which resource types are
applied and whether they fail, and your CLI version, OS and architecture. Stats are
tied to a random install id (also sent when Codify looks up plugin versions), never
to your name or machine. It never sends your configs, file paths, parameter values
or error messages.

DO_NOT_TRACK=1 or CODIFY_TELEMETRY_DISABLED=1 also turn it off.
CODIFY_TELEMETRY_DEBUG=1 prints every event instead of sending it.

For more information, visit: https://codifycli.com/docs/commands/telemetry`

  static args = {
    action: Args.string({ description: 'status, enable or disable', options: ['status', 'enable', 'disable'], default: 'status' }),
  }

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> disable',
    '<%= config.bin %> <%= command.id %> enable',
  ]

  async run(): Promise<void> {
    const { args } = await this.parse(Telemetry);

    switch (args.action) {
      case 'disable': {
        telemetry.setDisabled(true);
        this.log(chalk.green('Telemetry is now off.'));
        break;
      }

      case 'enable': {
        telemetry.setDisabled(false);
        this.log(chalk.green('Telemetry is now on.'));
        if (telemetry.disabledByEnv) {
          this.log('It stays off in this shell because DO_NOT_TRACK or CODIFY_TELEMETRY_DISABLED is set.');
        }

        break;
      }

      default: {
        if (telemetry.disabledByUser) {
          this.log('Telemetry is off (turned off with `codify telemetry disable`).');
        } else if (telemetry.disabledByEnv) {
          this.log('Telemetry is off in this shell (DO_NOT_TRACK or CODIFY_TELEMETRY_DISABLED is set).');
        } else {
          this.log('Telemetry is on. Run `codify telemetry disable` to turn it off.');
        }
      }
    }
  }
}
