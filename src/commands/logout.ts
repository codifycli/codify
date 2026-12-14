import { chalk } from '../ui/palette.js';

import { BaseCommand } from '../common/base-command.js';
import { LoginOrchestrator } from '../orchestrators/login.js';
import { LoginHelper } from '../connect/login-helper.js';

export default class Login extends BaseCommand {
  static summary = 'Log out of your Codify account.';

  static description = `Forgets the Codify login saved on this machine.

For more information, visit: https://codifycli.com/docs/commands/logout`;

  static flags = {}

  static examples = [
    '<%= config.bin %> <%= command.id %>',
  ]

  public async run(): Promise<void> {
    await LoginHelper.logout();
    console.log(chalk.green('\nSuccessfully logged out.'))

    await this.trackCompleted('success');
    process.exit(0);
  }
}
