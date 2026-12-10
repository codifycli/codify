import { chalk } from '../ui/palette.js';

import { BaseCommand } from '../common/base-command.js';
import { LoginOrchestrator } from '../orchestrators/login.js';
import { LoginHelper } from '../connect/login-helper.js';

export default class Login extends BaseCommand {
  static description =
    `Logout of Codify cloud account
    
For more information, visit: https://codifycli.com/docs/commands/logout
`

  static flags = {}

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> --path=../../import.codify.jsonc',
  ]

  public async run(): Promise<void> {
    await LoginHelper.logout();
    console.log(chalk.green('\nSuccessfully logged out.'))

    await this.trackCompleted('success');
    process.exit(0);
  }
}
