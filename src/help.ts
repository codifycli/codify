import { type Command, Help } from '@oclif/core';
import { colorize } from '@oclif/core/ux';
import { chalk } from './ui/palette.js';
import { stripVTControlCharacters as stripAnsi } from 'node:util';

enum HelpSection {
  INSTALL = 'INSTALL',
  CONFIG = 'CODIFY FILES',
  CLOUD = 'CLOUD',
  GENERAL = 'GENERAL',
}

// Installing things (the catalog and the agent) first, then the commands that work with codify files
const HelpOrganization = {
  [HelpSection.INSTALL]: [
    'prompt',
    'browse',
    'install',
    'uninstall',
    'retry',
  ],
  [HelpSection.CONFIG]: [
    'init',
    'import',
    'refresh',
    'validate',
    'plan',
    'apply',
    'destroy',
    'test',
  ],
  [HelpSection.CLOUD]: [
    'login',
    'logout',
    'edit',
    'connect',
    'cloud ssh',
  ],
  [HelpSection.GENERAL]: [
    'settings',
    'completion',
    'update',
  ],
}

export default class CustomHelp extends Help {
  formatCommands(commands: Command.Loadable[]): string {
    if (commands.length === 0) return ''

    const sections = Object.values(HelpSection).map((section) => this.formatSection(section, commands))
    return this.section('COMMANDS', sections.join('\n\n'))
  }

  formatSection(section: HelpSection, commands: Command.Loadable[]): string {
    const body = this.renderList(
      commands
        .filter((c) => HelpOrganization[section].includes(c.id))
        // In the order of the section
        .sort((a, b) => HelpOrganization[section].indexOf(a.id) - HelpOrganization[section].indexOf(b.id))
        .filter((c) => (this.opts.hideAliasesFromRoot ? !c.aliases?.includes(c.id) : true))
        .map((c) => {
          if (this.config.topicSeparator !== ':') c.id = c.id.replaceAll(':', this.config.topicSeparator)
          const summary = this.summary(c)
          return [
            colorize(this.config?.theme?.command, c.id),
            summary && colorize(this.config?.theme?.sectionDescription, stripAnsi(summary)),
          ]
        }),
      {
        indentation: 2,
        spacer: '\n',
        stripAnsi: this.opts.stripAnsi,
      },
    )

    return `${chalk.underline(section)}\n${body}`
  }
}
