import chalk from 'chalk';
import { CommandRequestData } from '@codifycli/schemas';
import readline from 'node:readline';

import { PluginError } from '../../common/errors.js';
import { ApplyResult } from '../../entities/apply-result.js';
import { type Notice } from '../../notices/notice-evaluator.js';
import { formatNotices } from '../notice-formatter.js';
import { MissingParameterPrompt, ResourceMissingParameters } from '../../entities/missing-parameter.js';
import { Plan } from '../../entities/plan.js';
import { applyEntryChalkColor, applyEntryLabel } from '../apply-result-formatter.js';
import { formatApplyOutput, formatApplyValidationError } from '../plugin-error-formatter.js';
import { ResourceConfig } from '../../entities/resource-config.js';
import { ResourceInfo } from '../../entities/resource-info.js';
import { Event, ctx } from '../../events/context.js';
import { FileModificationResult } from '../../generators/index.js';
import { ImportResult } from '../../orchestrators/import.js';
import {
  describeDestroySelection,
  destroyResourceLabel,
  type DestroyItemsRequest,
  type DestroyItemsSelection,
  parseDestroySelection,
} from '../../orchestrators/destroy-items.js';
import { prettyFormatPlan } from '../plan-pretty-printer.js';
import { PromptType, Reporter } from './reporter.js';
import type { TemplateCommandApprovalRequest } from '../../templates/template-command-approval.js';
import { formatSecretsApproval, formatTemplateCommandApproval } from '../template-command-formatter.js';
import type { SecretsApprovalRequest } from '../../variables/secrets-approval.js';
import { VariableValueType } from '@codifycli/schemas';
import { PREVIEW_LINES, type SlowResourceState } from '../../plugins/command-output-monitor.js';
import { formatDuration } from '../../utils/duration.js';
import { VerbosityLevel } from '../../utils/verbosity-level.js';
import type { VariablePromptRequest } from '../../variables/variable-resolver.js';
import { formatVariableDefault, formatVariableHint, formatVariableLabel, formatVariableQuestion } from '../variable-prompt-formatter.js';
import { formatRequiredBy } from '../required-by.js';

const SLOW_RESOURCE_HEARTBEAT_MS = 2 * 60_000;

export class PlainReporter implements Reporter {
  private readonly rl = readline.createInterface(process.stdin, process.stdout);
  silent = false;
  private slowResource: undefined | { last: SlowResourceState; timer: NodeJS.Timeout };

  constructor(attachListeners = true) {
    if (attachListeners) {
      ctx.on(Event.OUTPUT, (args) => !this.silent && process.stdout.write(args))
      ctx.on(Event.SLOW_RESOURCE, (state) => this.onSlowResource(state))
      ctx.on(Event.PROCESS_START, (name) => !this.silent && console.log(name))
      ctx.on(Event.PROCESS_FINISH, (name) => !this.silent && console.log(name))
      ctx.on(Event.SUB_PROCESS_START, (name) => !this.silent && console.log(name))
      ctx.on(Event.SUB_PROCESS_FINISH, (name) => !this.silent && console.log(name))
    }
  }

  /**
   * No live preview without a terminal UI: the last lines of a slow resource are printed once, then a short heartbeat
   * every SLOW_RESOURCE_HEARTBEAT_MS. Verbose mode already prints all output.
   */
  private onSlowResource(state: null | SlowResourceState): void {
    if (!state) {
      clearInterval(this.slowResource?.timer);
      this.slowResource = undefined;
      return;
    }

    if (this.slowResource?.last.resourceId === state.resourceId) {
      this.slowResource.last = state;
      return;
    }

    clearInterval(this.slowResource?.timer);
    const quiet = () => this.silent || VerbosityLevel.get() > 0;
    if (!quiet()) {
      const command = state.command ? ` (${state.command.command})` : '';
      const intro = state.waitingForInput
        ? `${state.resourceId} looks like it's waiting for input${command}`
        : `${state.resourceId} is taking a while${command}`;
      const lines = state.lines.slice(-PREVIEW_LINES);
      process.stdout.write(chalk.dim([`${intro}${lines.length > 0 ? ', latest output:' : ''}`, ...lines.map((line) => `  ${line}`)].join('\n')) + '\n');
    }

    const timer = setInterval(() => {
      const last = this.slowResource?.last;
      if (last && !quiet()) {
        process.stdout.write(chalk.dim(`${last.resourceId} still running (${formatDuration(Date.now() - last.startedAt)})${last.lines.length > 0 ? `: ${last.lines.at(-1)}` : ''}`) + '\n');
      }
    }, SLOW_RESOURCE_HEARTBEAT_MS);
    timer.unref();
    this.slowResource = { last: state, timer };
  }

  promptPressKeyToContinue(message?: string | undefined): Promise<void> {
    ctx.log(message);
    ctx.log(chalk.dim.gray('<press any key to continue>'))
    process.stdin.setRawMode(true)
    return new Promise((resolve) => {
      process.stdin.once('data', () => {
        process.stdin.setRawMode(false)
        resolve()
      })
    })
  }

  async hide(): Promise<void> {}

  async setRawMode(): Promise<void> {
    process.stdin.setRawMode(true);
  }

  async disableRawMode(): Promise<void> {
    process.stdin.setRawMode(false);
  }

  async displayImportWarning(): Promise<void> {
    ctx.log(chalk.bold('Additional information is required to continue import'))
    ctx.log('Some of the resources specified in the import support multiple instances. Additional information is required to identify the specific instance to import. If importing multiple instances is desired (for ex: multiple git clones) additional imports can be added in the prompt.')
  }

  async promptSecretsApproval(requests: SecretsApprovalRequest[]): Promise<boolean> {
    return this.promptConfirmation(formatSecretsApproval(requests) + ' ');
  }

  async promptTemplateCommandApproval(requests: TemplateCommandApprovalRequest[]): Promise<boolean> {
    return this.promptConfirmation(formatTemplateCommandApproval(requests) + ' ');
  }

  async promptDestroyItems(request: DestroyItemsRequest): Promise<DestroyItemsSelection | null> {
    if (!process.stdin.isTTY) {
      return null;
    }

    ctx.log(`${request.resourceId}: what do you want to remove?`);
    const offset = request.canDestroyResource ? 1 : 0;
    if (request.canDestroyResource) {
      ctx.log(`  [1] ${destroyResourceLabel(request)}`);
    }

    for (const [idx, item] of request.items.entries()) {
      ctx.log(`  [${idx + 1 + offset}] ${item.label} (${item.parameter})${item.declared ? ' *' : ''}`);
    }
    const hint = request.items.some((i) => i.declared)
      ? 'Enter the numbers to remove, separated by commas. Empty: the items in your config (*). "none": keep everything.'
      : 'Enter the numbers to remove, separated by commas. Empty or "none": keep everything.';

    let error: string | undefined;
    for (;;) {
      if (error) {
        ctx.log(chalk.red(error));
      }

      // eslint-disable-next-line no-await-in-loop
      const answer = await new Promise<string>((resolve) => {
        this.rl.question(`${hint}\n`, (value) => resolve(value));
      });

      const selection = parseDestroySelection(request, answer);
      if (typeof selection === 'string') {
        error = selection;
        continue;
      }

      ctx.log(`${request.resourceId}: remove -> ${describeDestroySelection(request, selection)}`);
      return selection;
    }
  }

  async promptOptions(message: string, options: string[]): Promise<number> {
    ctx.log(message);
    ctx.log('')

    const response = await new Promise((resolve) => {
      this.rl.question(`${options.map((o, idx) => `[${idx}] ${o} ` ).join(' ')}\n`, (answer) => resolve(answer));
    });

    const parsedNumber = Number.parseInt(response as string, 10);
    if (!Number.isInteger(parsedNumber) || parsedNumber < 0 || parsedNumber > options.length - 1) {
      throw new Error(`Invalid response ${response}`)
    }

    return Number.parseInt(response as string, 10);
  }

  async displayFileModifications(diffs: { file: string; modification: FileModificationResult; }[]): Promise<void> {
    ctx.log(chalk.bold('File modifications\n'))

    for (const diff of diffs) {
      ctx.log(chalk.bold(diff.file))
      ctx.log('')
      ctx.log(diff.modification.diff)
      ctx.log('')
    }
  }

  async displayMessage(message: string): Promise<void> {
    ctx.log(message);
  }

  async promptUserForValues(
    resourceInfoList: ResourceInfo[],
    promptType: PromptType
  ): Promise<ResourceConfig[]> {
    const requiredParameters = resourceInfoList.flatMap((r) => r.getRequiredParameters())
    if (requiredParameters.length > 0) {
      ctx.log('Some required information is needed for the import');
    }

    const result: ResourceConfig[] = [];
    for (const resourceInfo of resourceInfoList) {
      if (resourceInfo.getRequiredParameters().length > 0) {
        ctx.log(`Resource: "${resourceInfo.type}" requires additional information:`)
      }

      const requiredParameter = resourceInfo.getRequiredParameters()
      const configJson: Record<string, unknown> = { type: resourceInfo.type }
      for (const parameter of requiredParameter) {
        const response = await new Promise((resolve) => {
          this.rl.question(`${parameter.name} [${parameter.type}]: `, (answer) => resolve(answer));
        });

        configJson[parameter.name] = response;
      }

      result.push(new ResourceConfig(configJson as any))
    }

    return result;
  }

  async promptMissingParameters(requests: ResourceMissingParameters[]): Promise<unknown[][]> {
    ctx.log(chalk.bold('Some values are missing from the config. Please provide them to continue (they will not be saved to the config):'));

    const answers: unknown[][] = [];
    for (const { resource, parameters } of requests) {
      ctx.log(`Resource: "${resource.id}"`);
      if (resource.requiredBy.length > 0) {
        ctx.log(chalk.dim(`Added automatically · ${formatRequiredBy(resource.requiredBy)}`));
      }

      const resourceAnswers: unknown[] = [];
      for (const parameter of parameters) {
        if (parameter.description) {
          ctx.log(chalk.dim(parameter.description));
        }

        const question = `${parameter.label}${plainInputHint(parameter)}: `;
        resourceAnswers.push(await (parameter.sensitive ? this.questionHidden(question) : this.question(question)));
      }

      answers.push(resourceAnswers);
    }

    return answers;
  }

  asksUserInTerminal(): boolean {
    return Boolean(process.stdin.isTTY);
  }

  async promptVariable(request: VariablePromptRequest): Promise<unknown> {
    const defaultText = formatVariableDefault(request);
    ctx.log(`${chalk.bold(formatVariableQuestion(request))}${request.label && request.label !== request.name ? chalk.dim(`  ${formatVariableLabel(request)}`) : ''} (${formatVariableHint(request)}${defaultText === undefined ? '' : `, ${request.remembered ? 'last used' : 'default'}: ${defaultText}`})`);
    if (request.description) {
      ctx.log(chalk.dim(request.description));
    }

    if (request.error) {
      ctx.log(chalk.red(request.error));
    }

    const options = request.options ?? [];
    const isOptions = request.valueType === VariableValueType.ENUM || request.valueType === VariableValueType.MULTI_ENUM;
    if (isOptions) {
      ctx.log(options.map((o, idx) => `[${idx}] ${o}`).join('  '));
    }

    const prompt = request.valueType === VariableValueType.MULTI_ENUM ? 'Numbers or names, separated by commas: ' : '> ';
    const answer = (await (request.sensitive ? this.questionHidden(prompt) : this.question(prompt))).trim();
    if (answer === '') {
      return undefined;
    }

    // Options can be picked by their number
    const toOption = (value: string) => (/^\d+$/.test(value) && options[Number(value)] !== undefined ? options[Number(value)] : value);
    if (request.valueType === VariableValueType.ENUM) {
      return toOption(answer);
    }

    if (request.valueType === VariableValueType.MULTI_ENUM) {
      return answer.split(',').map((a) => toOption(a.trim())).filter(Boolean);
    }

    return answer;
  }

  private question(query: string): Promise<string> {
    return new Promise((resolve) => this.rl.question(query, resolve));
  }

  /** Same as question but the typed characters are not echoed */
  private async questionHidden(query: string): Promise<string> {
    const rl = this.rl as unknown as { _writeToOutput: (s: string) => void };
    const originalWrite = rl._writeToOutput;

    process.stdout.write(query);
    rl._writeToOutput = (s: string) => {
      if (s.includes('\n') || s.includes('\r')) {
        originalWrite.call(this.rl, s);
      }
    };

    try {
      return await this.question('');
    } finally {
      rl._writeToOutput = originalWrite;
    }
  }

  async displayProgress(): Promise<void> {}

  async promptInput(prompt: string, error?: string): Promise<string> {
    return new Promise((resolve) => {
      this.rl.question(prompt + (error ? chalk.red(`\n${error} `) : ''), (answer) => resolve(answer));
    });
  }

  async promptInitResultSelection(availableTypes: string[]): Promise<string[]> {
    return availableTypes;
  }

  async displayImportResult(importResult: ImportResult): Promise<void> {
    ctx.log();
    ctx.log(JSON.stringify(importResult.result.map((r) => r.raw), null, 2));

    if (importResult.errors.length > 0) {
      ctx.log('The following configs failed to import:')
      ctx.log(JSON.stringify(importResult.errors, null, 2));
    }
  }

  async promptSudo(pluginName: string, data: CommandRequestData): Promise<string | undefined> {
    ctx.log(chalk.blue(`Plugin: "${pluginName}" requires root access to run command: "${data.command}"`));
    return undefined;
  }

  async displayInitBanner(skipConfirmation?: boolean): Promise<void> {
    ctx.log(`Codify is a configuration-as-code tool that helps you setup and manage your system.
Use this init flow to get started quickly with Codify.
    `);

    if (!skipConfirmation) {
      await this.promptConfirmation('Codify will scan your system for any supported programs or settings and automatically generate configs for you.')
    }
  }

  async promptConfirmation(message: string): Promise<boolean> {
    const response = await new Promise((resolve) => {
      this.rl.question(`${message} (only 'yes' is accepted)`, (answer) => resolve(answer));
    });

    return response === 'yes';
  }

  async displayPlan(plan: Plan): Promise<void> {
    ctx.log(
      prettyFormatPlan(plan.filterNoopResources())
    );
  }

  async displayPluginError(error: PluginError): Promise<void> {
    if (error.errorData.errorType === 'apply_validation') {
      ctx.log(chalk.red(formatApplyValidationError(error)));
    } else {
      ctx.log(chalk.red(error.message));
    }

    const output = formatApplyOutput(error);
    if (output) {
      ctx.log(chalk.dim(output));
    }
  }

  async displayApplyComplete(result: ApplyResult): Promise<void> {
    const total = result.durationMs === undefined ? '' : chalk.dim(` in ${formatDuration(result.durationMs)}`);
    if (result.isPartialFailure()) {
      ctx.log(chalk.red('⚠ Apply completed with errors') + total);
    } else {
      ctx.log('🎉 Finished applying 🎉' + total);
    }

    if (result.entries.length > 0) {
      ctx.log('');
      for (const entry of result.entries) {
        const duration = entry.durationMs === undefined ? '' : chalk.dim(formatDuration(entry.durationMs));
        ctx.log(`  ${entry.id.padEnd(30)}${applyEntryChalkColor(entry)(applyEntryLabel(entry).padEnd(12))}${duration}`.trimEnd());
      }
    }

    if (result.isPartialFailure()) {
      ctx.log('');
      for (const error of result.errors) {
        await this.displayPluginError(error);
      }
    }

    if (result.notes.length > 0) {
      ctx.log('');
      const grouped = groupNotesByMessage(result.notes);
      for (const { message, resourceTypes } of grouped) {
        const prefix = resourceTypes.length > 0 ? `${resourceTypes.join(', ')}: ` : '';
        ctx.log(chalk.yellow(`⚠ ${prefix}${message}`));
      }
    }

    if (result.notices.length > 0) {
      ctx.log('');
      ctx.log(formatNotices(result.notices));
    }
  }

  async displayNotices(notices: Notice[]): Promise<void> {
    ctx.log('');
    ctx.log(formatNotices(notices));
  }
}

function groupNotesByMessage(notes: ApplyResult['notes']): { message: string; resourceTypes: string[] }[] {
  const map = new Map<string, string[]>();
  for (const note of notes) {
    const existing = map.get(note.message);
    if (existing) {
      if (note.resourceType && !existing.includes(note.resourceType)) {
        existing.push(note.resourceType);
      }
    } else {
      map.set(note.message, note.resourceType ? [note.resourceType] : []);
    }
  }
  return [...map.entries()].map(([message, resourceTypes]) => ({ message, resourceTypes }));
}

/** Ex: ` (separate items with spaces, optional: press Enter to skip)` */
function plainInputHint(parameter: MissingParameterPrompt): string {
  const hints = [
    ...(parameter.type === 'array' ? ['separate items with spaces'] : []),
    ...(parameter.type === 'number' || parameter.type === 'integer' ? ['a number'] : []),
    ...(parameter.type === 'boolean' ? ['yes or no'] : []),
    ...(parameter.type === 'object' ? ['a JSON object'] : []),
    ...(parameter.reason === 'optional' ? ['optional: press Enter to skip'] : []),
  ];

  return hints.length > 0 ? ` (${hints.join(', ')})` : '';
}
