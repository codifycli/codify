import { Args } from '@oclif/core';
import chalk from 'chalk';

import type { TemplateSummary } from '../api/dashboard/types.js';

import { ApplyCommand } from '../common/apply-command.js';
import { displayName, TemplateBrowser } from '../templates/template-browser.js';
import { DefaultReporter } from '../ui/reporters/default-reporter.js';
import Apply from './apply.js';

// The same flags as apply: the picked template is applied. Without --resource / --template (there is no target).
const { resource: _resource, template: _template, ...applyFlags } = Apply.flags;

export default class Template extends ApplyCommand {
  static aliases = ['templates'];
  // The query can be several words (codify template python data)
  static strict = false;
  static description =
`Browse the Codify templates and apply one.

Shows the popular templates first, then every template that supports your OS. Type to
search, use the arrow keys to move and enter to apply the highlighted template. The plan
is shown and has to be approved before anything is installed, as with ${chalk.bold.bgMagenta(' codify apply ')}.

Without a terminal (or with ${chalk.bold.bgMagenta(' --output json ')} / ${chalk.bold.bgMagenta(' --output plain ')}), the templates are listed instead.

For more information, visit: https://codifycli.com/docs/commands/template
`

  static flags = applyFlags;

  static args = {
    query: Args.string({ description: 'Start with this search' }),
  }

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> python',
    '<%= config.bin %> <%= command.id %> -o json',
  ]

  public async run(): Promise<void> {
    const { flags, raw } = await this.parse(Template);
    const query = raw.filter((token) => token.type === 'arg').map((token) => token.input).join(' ').trim() || undefined;

    if (!(this.reporter instanceof DefaultReporter) || !process.stdin.isTTY) {
      await this.list(query, flags.output === 'json');
      await this.trackCompleted('success');
      process.exit(0);
    }

    const selected = await TemplateBrowser.select(this.reporter, { query });
    if (!selected) {
      await this.reporter.hide();
      console.log('No template selected.');
      await this.trackCompleted('cancelled');
      process.exit(0);
    }

    await this.apply({ flags, raw, targetKind: 'template', targets: [selected.fullName] });
  }

  /** Prints the templates (no terminal to browse in): text, or JSON for scripts */
  private async list(query: string | undefined, json: boolean): Promise<void> {
    const os = process.platform === 'darwin' ? 'Darwin' : (process.platform === 'linux' ? 'Linux' : undefined);
    const results = await TemplateBrowser.search(query ?? '', { os });

    if (json) {
      console.log(JSON.stringify({
        popular: results.popular,
        // false: nothing matched the query, every template is listed
        searched: results.searched,
        templates: results.templates,
        total: results.total,
      }, null, 2));
      return;
    }

    if (query && !results.searched) {
      console.log(`No templates match "${query}". Every template:\n`);
    }

    const section = (title: string, templates: TemplateSummary[]) => {
      if (templates.length === 0) return;
      console.log(chalk.bold(title));
      for (const t of templates) {
        console.log(`  ${t.fullName}  ${displayName(t)}${t.description ? chalk.dim(` - ${t.description}`) : ''}`);
      }

      console.log();
    };

    section('Popular', results.popular);
    section(results.searched ? `Results (${results.total})` : 'All templates', results.templates);
    console.log(`Apply one with: ${chalk.bold('codify apply <name>')}`);
  }
}
