import { OS } from '@codifycli/schemas';
import os from 'node:os';

import type { RegistryTemplate } from '../api/dashboard/types.js';
import type { Reporter } from '../ui/reporters/reporter.js';
import type { ApprovalMessage } from '../ui/template-command-formatter.js';

import { NothingSelectedError } from '../common/errors.js';
import { type CodifySource, CodifySourceType } from '../parser/entities.js';
import { chalk } from '../ui/palette.js';

/** A template that isn't made for this machine's OS. */
export type OsMismatch = {
  /** `@profile/name` */
  template: string;
  /** Where the template is listed: macOS, linux */
  os: string[];
}

const OS_NAMES: Record<string, string> = { linux: 'Linux', macOS: 'macOS' };
const MARKETPLACE_OS: Record<string, string> = { [OS.Darwin]: 'macOS', [OS.Linux]: 'linux' };

/** The marketplace's name of this machine's OS (macOS, linux), or undefined on other systems. */
export function marketplaceOs(type = os.type()): string | undefined {
  return MARKETPLACE_OS[type];
}

export function osName(value: string): string {
  return OS_NAMES[value] ?? value;
}

export const TemplateOsCheck = {
  /**
   * The templates of `codify install` (or picked in the browser) whose publisher or detected resources say they don't
   * run on this OS. An empty `os` (older templates, older API) means every OS.
   */
  mismatches(source: CodifySource | null | undefined, type = os.type()): OsMismatch[] {
    const here = marketplaceOs(type);
    if (!here || source?.type !== CodifySourceType.TEMPLATE) return [];

    return source.targets
      .map((target) => ('template' in target ? target.template : undefined))
      .filter((template): template is RegistryTemplate => Boolean(template?.os?.length) && !template!.os!.includes(here))
      .map((template) => ({ os: template.os!, template: template.fullName ?? template.name }));
  },

  /**
   * Warns before installing templates that aren't made for this OS, with the option to continue anyway. Declining
   * cancels the run quietly. Reporters that can't ask (Json, the chat, no terminal) continue.
   */
  async confirm(source: CodifySource | null | undefined, reporter: Reporter, type = os.type()): Promise<void> {
    const mismatches = TemplateOsCheck.mismatches(source, type);
    if (mismatches.length === 0 || !reporter.promptOsMismatch) return;

    const proceed = await reporter.promptOsMismatch(osMismatchMessage(mismatches, marketplaceOs(type)!));
    if (proceed === false) {
      throw new NothingSelectedError('Cancelled.');
    }
  },
};

export function osMismatchMessage(mismatches: OsMismatch[], here: string): ApprovalMessage {
  const lines = mismatches.map(({ os: supported, template }) =>
    `${chalk.bold(template)}  ${chalk.dim(`made for ${supported.map((o) => osName(o)).join(' and ')}`)}`);
  const isOne = mismatches.length === 1;

  return {
    lines: [
      ...lines,
      '',
      chalk.dim(`Resources that don't exist on ${osName(here)} fail or are skipped. The plan shows what would change before anything does.`),
    ],
    question: 'Continue anyway?',
    title: `${chalk.bold(isOne ? 'This template isn\'t made for' : 'These templates aren\'t made for')} ${chalk.yellow(osName(here))}`,
  };
}
