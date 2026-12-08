import { Args } from '@oclif/core';
import chalk from 'chalk';

import type { RegistryResourceSummary } from '../api/dashboard/types.js';

import { DashboardApiClient } from '../api/dashboard/index.js';
import { currentOs } from '../browse/browser.js';
import { categoryLabel, ResourceCatalog, type ResourceSummary } from '../browse/resource-catalog.js';
import { ApplyCommand } from '../common/apply-command.js';
import { ConfigType } from '../entities/config.js';
import { DefaultReporter } from '../ui/reporters/default-reporter.js';
import Apply from './apply.js';

// The same flags as apply: the picked resource is applied. Without --resource / --template (there is no target).
const { resource: _resource, template: _template, ...applyFlags } = Apply.flags;

export default class Resource extends ApplyCommand {
  static aliases = ['resources'];
  // The query can be several words (codify resource node version)
  static strict = false;
  static description =
`Browse the resources Codify can install and configure, and apply one.

Lists the resources of the plugins that support your OS, by category. Type to search, use
the arrow keys to move and enter to apply the highlighted resource: you are asked for its
main values (ex: the formulae for homebrew), then the plan is shown and has to be approved
before anything is installed, as with ${chalk.bold.bgMagenta(' codify apply <type> ')}. To browse templates, use
${chalk.bold.bgMagenta(' codify template ')}.

Without a terminal (or with ${chalk.bold.bgMagenta(' --output json ')} / ${chalk.bold.bgMagenta(' --output plain ')}), the resources of the registry are
listed instead.

For more information, visit: https://codifycli.com/docs/commands/resource
`

  static flags = applyFlags;

  static args = {
    query: Args.string({ description: 'Start with this search' }),
  }

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> node',
    '<%= config.bin %> <%= command.id %> -o json',
  ]

  public async run(): Promise<void> {
    const { flags, raw } = await this.parse(Resource);
    const query = raw.filter((token) => token.type === 'arg').map((token) => token.input).join(' ').trim() || undefined;

    if (!(this.reporter instanceof DefaultReporter) || !process.stdin.isTTY) {
      await this.list(query, flags.output === 'json');
      await this.trackCompleted('success');
      process.exit(0);
    }

    await this.apply({ browse: { kinds: ['resource'], query }, flags, raw, targets: [] });
  }

  /**
   * Prints the resources (no terminal to browse in): text, or JSON for scripts. Lists the registry's resources (the
   * default plugin) without starting the plugins.
   */
  private async list(query: string | undefined, json: boolean): Promise<void> {
    const os = currentOs();
    const registry = (await DashboardApiClient.listResources({ os }))
      // Core blocks (variable, notice, ...) are in the registry too, but are only used in files
      .filter((r) => !CORE_BLOCKS.has(r.type))
      .filter((r) => !os || r.os.length === 0 || r.os.includes(os));
    const results = ResourceCatalog.search(ResourceCatalog.sortByCategory(registry.map(toSummary)), query ?? '');

    if (json) {
      console.log(JSON.stringify({
        popular: results.popular,
        resources: results.resources,
        // false: nothing matched the query, every resource is listed
        searched: results.searched,
      }, null, 2));
      return;
    }

    if (query && !results.searched) {
      console.log(`No resources match "${query}". Every resource:\n`);
    }

    let category: null | string | undefined;
    const hasCategories = results.resources.some((r) => r.category);
    for (const resource of results.resources) {
      if (!results.searched && hasCategories && resource.category !== category) {
        if (category !== undefined) console.log();
        category = resource.category;
        console.log(chalk.bold(categoryLabel(category)));
      }

      console.log(`  ${resource.type}${resource.description ? chalk.dim(` - ${resource.description}`) : ''}`);
    }

    console.log(`\nApply one with: ${chalk.bold('codify apply <type>')}`);
  }
}

const CORE_BLOCKS = new Set<string>([ConfigType.NOTICE, ConfigType.PROJECT, ConfigType.TEMPLATE, ConfigType.VARIABLE]);

function toSummary(resource: RegistryResourceSummary): ResourceSummary {
  return {
    asksFor: [],
    category: resource.category,
    description: resource.description,
    keywords: resource.keywords,
    templateCount: resource.templateCount,
    type: resource.type,
  };
}
