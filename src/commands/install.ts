import { Args } from '@oclif/core'
import { chalk } from '../ui/palette.js';

import { ApplyCommand, applyFlags } from '../common/apply-command.js';
import { parseTargets, targetFlags } from '../common/target-flags.js';

export default class Install extends ApplyCommand {
  // Any number of resource types and templates can be passed
  static strict = false;
  // Templates and resources are often actions (a script to run), so `codify run <name>` reads better for them
  static aliases = ['run'];
  static summary = 'Install tools, apps, settings and templates.';
  static description =
`Install tools, apps, settings and templates, without a codify file.

Each argument is a resource type of the plugins (ex: nvm, homebrew, git) or a template
from the Codify registry (ex: @codify/python-data). You are asked for the main values of
each resource (ex: the Node versions for nvm), then the plan is shown and has to be
approved before anything is installed. Resource types and templates can be combined:
resources of later templates that match earlier ones are merged into them. Use
${chalk.bold.bgMagenta(' --resource ')} or ${chalk.bold.bgMagenta(' --template ')} to skip the detection (ex: when a template has the same
name as a resource type).

${chalk.bold.bgMagenta(' codify run ')} is the same command, for templates and resources that run something
rather than install it.

With no argument, or a name that isn't found, the browser opens (see ${chalk.bold.bgMagenta(' codify browse ')}).

Commands (actions) that come from templates always have to be approved, even with -y.
Use ${chalk.bold.bgMagenta(' -yy ')} or ${chalk.bold.bgMagenta(' --auto-approve-all ')} to approve them as well.

To apply a codify file, use ${chalk.bold.bgMagenta(' codify apply ')}.

For more information, visit: https://codifycli.com/docs/commands/install
`

  static flags = {
    ...applyFlags,
    ...targetFlags,
  }

  static args = {
    targets: Args.string({ description: 'Resource types and template names' }),
  }

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> nvm pyenv',
    '<%= config.bin %> <%= command.id %> @codify/python-data',
    '<%= config.bin %> <%= command.id %> @codify/python-data nvm',
    '<%= config.bin %> <%= command.id %> --template <template name>',
    '<%= config.bin %> <%= command.id %> -o json nvm',
    '<%= config.bin %> <%= command.id %> -yy @codify/python-data',
  ]

  public async run(): Promise<void> {
    const { flags, raw } = await this.parse(Install)

    const { targets, targetKind } = parseTargets(flags, raw);
    if (targets.length === 0) {
      await this.apply({ browse: { kinds: ['template', 'resource'] }, flags, raw });
      return;
    }

    await this.apply({ flags, raw, targetKind, targets });
  }
}
