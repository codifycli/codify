import { Args } from '@oclif/core'
import { chalk } from '../ui/palette.js';

import { ApplyCommand, applyFlags } from '../common/apply-command.js';
import { fileArgument } from '../common/target-flags.js';

export default class Apply extends ApplyCommand {
  static description =
`Make this machine match a codify file.

Codify first generates a plan to determine the necessary execution steps. See
${chalk.bold.bgMagenta(' codify plan --help ')} for more details.
The execution plan will be presented and approval will be asked before Codify applies
any changes.

For scripts: use ${chalk.bold.bgMagenta(' --output json ')} which will skip approval and 
apply changes directly.

Commands (actions) that come from templates always have to be approved, even with -y.
Use ${chalk.bold.bgMagenta(' -yy ')} or ${chalk.bold.bgMagenta(' --auto-approve-all ')} to approve them as well.

The file can be a local file or directory, or the id of a setup on the Codify dashboard.
With no argument, the codify file in the current directory is used. Without one, you can
pick one of your setups (when logged in).

To install a tool or a template without a codify file, use ${chalk.bold.bgMagenta(' codify install ')}.

For more information, visit: https://codifycli.com/docs/commands/apply
`

  static flags = applyFlags;

  static args = {
    file: Args.string({ description: 'A codify file or directory, or a dashboard document id' }),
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
