import { Args } from '@oclif/core'
import { pathFlag } from '../common/base-command.js';

import { ApplyCommand, applyFlags } from '../common/apply-command.js';
import { fileArgument } from '../common/target-flags.js';

export default class Apply extends ApplyCommand {
  static summary = 'Make this machine match a codify file.';

  static description = `Codify computes a plan (see codify plan --help), shows it, and only changes this machine when you approve it. The -y flag approves the plan, but commands from templates still ask. Pass -yy or --auto-approve-all to approve those too.

FILE can be a codify file, a folder or the id of a setup on the Codify dashboard. With no argument, Codify uses the codify file in the current folder. When there isn't one and you are logged in, you can pick one of your setups.

For scripts, --output json approves the plan without asking and stops with an error when it needs an answer: pass variables with --var and the sudo password with -S. To install a tool or a template without a codify file, use codify install.

For more information, visit: https://codifycli.com/docs/commands/apply`;

  static flags = { ...applyFlags, path: pathFlag() };

  static args = {
    file: Args.string({ description: 'A codify file or folder, or the id of a setup on the Codify dashboard' }),
  }

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> ./my-setup.codify.jsonc',
    '<%= config.bin %> <%= command.id %> ~/dotfiles',
    '<%= config.bin %> <%= command.id %> <document id>',
    '<%= config.bin %> <%= command.id %> -o json',
    '<%= config.bin %> <%= command.id %> -S <sudo password>',
    '<%= config.bin %> <%= command.id %> -yy',
  ]

  public async run(): Promise<void> {
    const { args, flags, raw } = await this.parse(Apply)

    await this.apply({ flags, path: fileArgument(flags, args.file), raw });
  }
}
