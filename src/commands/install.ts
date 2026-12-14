import { Args } from '@oclif/core'

import { ApplyCommand, applyFlags } from '../common/apply-command.js';
import { rejectedPathFlag } from '../common/base-command.js';
import { parseTargets, targetFlags } from '../common/target-flags.js';

export default class Install extends ApplyCommand {
  // Any number of resource types and templates can be passed
  static strict = false;
  // Templates and resources are often actions (a script to run), so `codify run <name>` reads better for them
  static aliases = ['run'];
  static summary = 'Install tools, apps, settings and templates.';
  static description = `Installs without a codify file. Each argument is a resource type (ex: nvm, homebrew, git) or a template from the Codify registry (ex: @codify/python-data), and you can mix both. Codify asks for the main values of each resource (ex: the Node versions for nvm), then shows the plan and waits for your approval. When a later template has a resource that matches an earlier one, the two are merged.

Codify tells resource types and templates apart by their names. Pass --resource or --template when a template has the same name as a resource type. With no argument, or a name Codify can't find, the browser opens (see codify browse).

The -y flag approves the plan, but commands that come from templates still ask. Pass -yy or --auto-approve-all to approve those too. codify run is the same command, for templates and resources that run something instead of installing it. To apply a codify file, use codify apply.

For more information, visit: https://codifycli.com/docs/commands/install`;

  static flags = {
    ...applyFlags,
    ...targetFlags,
    path: rejectedPathFlag,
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
