import { Args, Flags } from '@oclif/core';
import { chalk } from '../ui/palette.js';

import type { RegistryResourceSummary, TemplateSummary } from '../api/dashboard/types.js';

import { DashboardApiClient } from '../api/dashboard/index.js';
import { type BrowseKind, currentOs } from '../browse/browser.js';
import { categoryLabel, type ResourceBrowserResults, ResourceCatalog, type ResourceSummary } from '../browse/resource-catalog.js';
import { ApplyCommand, applyFlags } from '../common/apply-command.js';
import { ConfigType } from '../entities/config.js';
import { displayName, TemplateBrowser, type TemplateBrowserResults } from '../templates/template-browser.js';
import { DefaultReporter } from '../ui/reporters/default-reporter.js';

export default class Browse extends ApplyCommand {
  // The query can be several words (codify browse python data)
  static strict = false;
  static summary = 'Browse the templates and resources you can install.';
  static description =
`Browse the templates and resources you can install, and install one.

Templates are setups made of several resources (ex: a Python data science environment).
Resources are single tools, apps and settings (ex: nvm, homebrew, git). Only what supports
your OS is shown, the most popular first. Type to search, use tab to switch between
templates and resources, the arrow keys to move and enter to install the highlighted item.
Press ctrl+t to pick several. You are asked for the main values of a resource (ex: the
formulae for homebrew), then the plan is shown and has to be approved before anything is
installed, as with ${chalk.bold.bgMagenta(' codify install ')}.

Without a terminal (or with ${chalk.bold.bgMagenta(' --output json ')} / ${chalk.bold.bgMagenta(' --output plain ')}), they are listed instead.

For more information, visit: https://codifycli.com/docs/commands/browse
`

  static flags = {
    ...applyFlags,
    'templates': Flags.boolean({
      description: 'Only templates.',
      exclusive: ['resources'],
    }),
    'resources': Flags.boolean({
      description: 'Only resources.',
      exclusive: ['templates'],
    }),
  };

  static args = {
    query: Args.string({ description: 'Start with this search' }),
  }

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> python',
    '<%= config.bin %> <%= command.id %> --templates',
    '<%= config.bin %> <%= command.id %> --resources node',
    '<%= config.bin %> <%= command.id %> -o json',
  ]

  public async run(): Promise<void> {
    const { flags, raw } = await this.parse(Browse);
    if (flags.path) {
      throw new Error('--path is for codify files (ex: codify apply --path ~/setup).');
    }

    const query = raw.filter((token) => token.type === 'arg').map((token) => token.input).join(' ').trim() || undefined;
    const kinds: BrowseKind[] = flags.templates ? ['template'] : (flags.resources ? ['resource'] : ['template', 'resource']);

    if (!(this.reporter instanceof DefaultReporter) || !process.stdin.isTTY) {
      await Browse.list(kinds, query, flags.output === 'json');
      await this.trackCompleted('success');
      process.exit(0);
    }

    await this.apply({ browse: { kinds, query }, flags, raw });
  }

  /** Prints the templates and resources (no terminal to browse in): text, or JSON for scripts */
  static async list(kinds: BrowseKind[], query: string | undefined, isJson: boolean): Promise<void> {
    const [templates, resources] = await Promise.all([
      kinds.includes('template') ? TemplateBrowser.search(query ?? '', { os: currentOs() }) : undefined,
      kinds.includes('resource') ? this.searchRegistryResources(query) : undefined,
    ]);

    if (isJson) {
      const templateJson = templates && {
        popular: templates.popular,
        // false: nothing matched the query, every template is listed
        searched: templates.searched,
        templates: templates.templates,
        total: templates.total,
      };
      const resourceJson = resources && {
        popular: resources.popular,
        resources: resources.resources,
        // false: nothing matched the query, every resource is listed
        searched: resources.searched,
      };
      console.log(JSON.stringify(
        templateJson && resourceJson ? { resources: resourceJson, templates: templateJson } : (templateJson ?? resourceJson),
        null,
        2,
      ));
      return;
    }

    if (templates) printTemplates(templates, query);
    if (resources) printResources(resources, query, Boolean(templates));
    console.log(`Install one with: ${chalk.bold('codify install <name>')}`);
  }

  /** The registry's resources (the default plugin) for this OS, without starting the plugins */
  private static async searchRegistryResources(query: string | undefined) {
    const os = currentOs();
    const registry = (await DashboardApiClient.listResources({ os }))
      // Core blocks (variable, notice, ...) are in the registry too, but are only used in files
      .filter((r) => !CORE_BLOCKS.has(r.type))
      .filter((r) => !os || r.os.length === 0 || r.os.includes(os));
    return ResourceCatalog.search(ResourceCatalog.sortByCategory(registry.map((r) => toSummary(r))), query ?? '');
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

function printTemplates(results: TemplateBrowserResults, query: string | undefined): void {
  if (query && !results.searched) {
    console.log(`No templates match "${query}". Every template:\n`);
  }

  const section = (title: string, list: TemplateSummary[]) => {
    if (list.length === 0) return;
    console.log(chalk.bold(title));
    for (const t of list) {
      console.log(`  ${t.fullName}  ${displayName(t)}${t.description ? chalk.dim(` - ${t.description}`) : ''}`);
    }

    console.log();
  };

  section('Popular templates', results.popular);
  section(results.searched ? `Templates (${results.total})` : 'All templates', results.templates);
}

function printResources(results: ResourceBrowserResults, query: string | undefined, withHeading: boolean): void {
  if (withHeading) {
    console.log(chalk.bold('Resources'));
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

  console.log();
}
