import { Flags } from '@oclif/core';
import { chalk } from '../ui/palette.js';

import { BaseCommand } from '../common/base-command.js';
import { LoginOrchestrator } from '../orchestrators/login.js';

// @ts-ignore
export default class Login extends BaseCommand {
  static summary = 'Log in to your Codify account.';

  static description = `Opens your browser to log in. To log in without a browser, pass your username and password with --username and --password. Once you are logged in, you can apply your setups from the Codify dashboard by their id.

For more information, visit: https://codifycli.com/docs/commands/login`;

  static baseFlags = {
    username: Flags.string({ char: 'u', description: 'Your username, to log in without a browser.' }),
    password: Flags.string({ char: 'p',  description: 'Your password, with --username.' }),
  }

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> --username <username> --password <password>',
  ]

  public async run(): Promise<void> {
    const { flags } = await this.parse(Login)

    await LoginOrchestrator.run({ username: flags.username, password: flags.password });
    console.log(chalk.green('\nSuccessfully logged in!'))

    await this.trackCompleted('success');
    process.exit(0);
  }
}
