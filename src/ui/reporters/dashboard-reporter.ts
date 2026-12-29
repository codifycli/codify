import { type CommandRequestData } from '@codifycli/schemas';
import fs from 'node:fs/promises';
import { stripVTControlCharacters } from 'node:util';

import type { PluginError } from '../../common/errors.js';
import type { ApplyResult } from '../../entities/apply-result.js';
import type { ResourceMissingParameters } from '../../entities/missing-parameter.js';
import type { Plan } from '../../entities/plan.js';
import type { ResourceInfo } from '../../entities/resource-info.js';
import type { FileModificationResult } from '../../generators/index.js';
import type { Notice } from '../../notices/notice-evaluator.js';
import type { DestroyItemsRequest, DestroyItemsSelection } from '../../orchestrators/destroy-items.js';
import type { ImportResult } from '../../orchestrators/import.js';
import type { SlowResourceState } from '../../plugins/command-output-monitor.js';
import type { RunningCommand } from '../../plugins/running-command.js';
import type { RunMessage, RunProgress, RunQuery, RunRequest, RunStepStatus, RunValueField } from '../../run/protocol.js';
import type { RunChannel } from '../../run/run-channel.js';
import type { CommandOutcome } from '../../telemetry/run-stats.js';
import type { TemplateCommandApprovalRequest } from '../../templates/template-command-approval.js';
import type { SecretsApprovalRequest } from '../../variables/secrets-approval.js';
import type { VariableForm, VariablePromptRequest } from '../../variables/variable-resolver.js';

import { ParameterSuggestions } from '../../common/parameter-suggestions.js';
import { ResourceConfig } from '../../entities/resource-config.js';
import { ctx, Event, ProcessName, SubProcessName, SubprocessFinishStatus } from '../../events/context.js';
import { commandOutputMonitor } from '../../plugins/command-output-monitor.js';
import { TerminalLines } from '../../plugins/terminal-lines.js';
import { RUN_PROTOCOL_VERSION } from '../../run/protocol.js';
import {
  maskSensitive,
  toRunError,
  toRunNotice,
  toRunPlan,
  toRunResult,
  toRunValueField,
  toRunVariableField,
} from '../../run/run-serializer.js';
import { checkAnswer } from '../../run/run-values.js';
import { parseQualifiedReference } from '../../targets/target.js';
import { SudoUtils } from '../../utils/sudo.js';
import { VerbosityLevel } from '../../utils/verbosity-level.js';
import { parameterLabel } from '../parameter-label.js';
import { ProgressLabelMapping } from '../progress-labels.js';
import { PromptType, type Reporter } from './reporter.js';

const LOG_INTERVAL_MS = 50;

/** An answer that can't be used: the request stays open and the page shows why */
class Rejection {
  constructor(readonly message?: string, readonly errors?: Record<string, string>) {}
}

interface PendingRequest {
  kind: RunRequest['kind'];
  /** Resolves the prompt, or returns why the answer can't be used */
  answer(answer: unknown): Promise<Rejection | undefined>;
  fail(error: Error): void;
  query?(query: RunQuery): Promise<unknown>;
}

const STEP_STATUS: Record<SubprocessFinishStatus, RunStepStatus> = {
  [SubprocessFinishStatus.FAILED]: 'failed',
  [SubprocessFinishStatus.SKIPPED]: 'skipped',
  [SubprocessFinishStatus.SUCCESS]: 'finished',
};

/**
 * Shows the run on a page of the dashboard (or the desktop app) instead of drawing in a terminal: what happens is sent
 * as events of the run protocol (src/run/protocol.ts), and prompts are requests the page answers. The page only shows
 * and asks: answers are checked here, so every prompt has the same rules as in the terminal.
 *
 * The run still has a terminal (the pty of `codify connect`), only used while a command needs one (setRawMode, or the
 * user interacting with a command).
 */
export class DashboardReporter implements Reporter {
  silent = false;

  private readonly pending = new Map<string, PendingRequest>();
  private readonly suggestions = new ParameterSuggestions();
  private requestCount = 0;

  private plan: Plan | undefined;
  /** What the page shows: says what a confirmation is about */
  private onScreen: 'files' | 'general' | 'plan' = 'general';
  private progress: RunProgress | null = null;
  private failedKeys: string[] = [];

  private commandLines = new TerminalLines();
  private log = '';
  private logResource: string | undefined;
  private logTimer: NodeJS.Timeout | undefined;

  /** The terminal is handed over to a command that asked for it */
  private hasTerminal = false;
  private terminalCommand: string | undefined;
  private leaveCommand: (() => void) | undefined;

  private savePassword: ((password: string) => Promise<boolean>) | undefined;
  private isPasswordSaved = false;
  private finished = false;

  constructor(
    private readonly channel: RunChannel,
    run: { command: string; version: string },
    private readonly onCancel: () => void,
  ) {
    void channel.send({ command: run.command, protocol: RUN_PROTOCOL_VERSION, type: 'start', version: run.version });
    channel.onMessage((message) => {
      this.onMessage(message).catch((error) => ctx.debug(`Run message failed: ${error}`));
    });

    // The page has a log for everything: every command is printed there
    ctx.previewsCommands = false;
    ctx.on(Event.OUTPUT, (text) => this.onOutput(String(text)));
    ctx.on(Event.PLUGIN_STDOUT, (_plugin, data) => this.onCommandOutput(String(data)));
    ctx.on(Event.COMMAND_STARTED, (command) => this.onCommandStarted(command));
    ctx.on(Event.COMMAND_FINISHED, () => this.onCommandFinished());
    ctx.on(Event.COMMAND_PREVIEW, (commands) => { void this.send({ commands, type: 'commands' }); });
    ctx.on(Event.SLOW_RESOURCE, (state) => this.onPreview(state));
    ctx.on(Event.PROCESS_START, (name) => this.onProcessStart(name));
    ctx.on(Event.PROCESS_FINISH, () => this.onProcessFinish());
    ctx.on(Event.SUB_PROCESS_START, (name, additionalName) => this.onStepStart(name, additionalName));
    ctx.on(Event.SUB_PROCESS_FINISH, (name, additionalName, status) => this.onStepFinish(name, additionalName, status));
  }

  /** The user answers, on the page: optional values are asked and answers remembered like in a terminal */
  asksUserInTerminal(): boolean {
    return true;
  }

  // ----- What happens -----

  async displayPlan(plan: Plan): Promise<void> {
    this.plan = plan;
    this.onScreen = 'plan';
    await this.send({ plan: toRunPlan(plan), type: 'plan' });
  }

  /** The page always shows the progress */
  async displayProgress(): Promise<void> {}

  async displayInitBanner(): Promise<void> {}

  async hide(): Promise<void> {}

  async displayApplyComplete(result: ApplyResult): Promise<void> {
    this.onScreen = 'general';
    await this.send({ result: toRunResult(result, this.plan, this.failedKeys), type: 'applied' });
  }

  async displayNotices(notices: Notice[]): Promise<void> {
    await this.send({ notices: notices.map((notice) => toRunNotice(notice)), type: 'notices' });
  }

  async displayMessage(message: string): Promise<void> {
    await this.send({ text: stripVTControlCharacters(message).trim(), type: 'message' });
  }

  async displayImportResult({ errors, result }: ImportResult): Promise<void> {
    await this.send({ errors, resources: result.map((resource) => resource.toJson() as never), type: 'imported' });
  }

  async displayFileModifications(files: Array<{ file: string; modification: FileModificationResult }>): Promise<void> {
    this.onScreen = 'files';
    await this.send({
      files: await Promise.all(files.map(async ({ file, modification }) => ({
        diff: stripVTControlCharacters(modification.diff),
        file,
        newFile: modification.newFile,
        previousFile: await fs.readFile(file, 'utf8').catch(() => undefined),
      }))),
      type: 'files',
    });
  }

  async displayPluginError(error: PluginError): Promise<void> {
    await this.displayError(error);
  }

  async displayError(error: Error): Promise<void> {
    await this.send({ error: toRunError(error), type: 'error' });
  }

  async finish(outcome: CommandOutcome): Promise<void> {
    if (this.finished) return;

    this.finished = true;
    await this.send({ outcome, type: 'end' });
    await this.channel.flush();
    this.channel.close();
  }

  setSleepPrevented(active: boolean): void {
    void this.send({ active, type: 'awake' });
  }

  // ----- What the user is asked -----

  async promptConfirmation(message: string): Promise<boolean> {
    const about = this.onScreen;
    this.onScreen = 'general';
    return this.askYesNo({ about, kind: 'confirm', message: stripVTControlCharacters(message) });
  }

  async promptOptions(message: string, options: string[]): Promise<number> {
    return this.ask(
      { kind: 'options', message: stripVTControlCharacters(message).trim(), options },
      (answer) => (Number.isInteger(answer) && (answer as number) >= 0 && (answer as number) < options.length
        ? answer as number
        : new Rejection('Pick one of the options')),
    );
  }

  async promptInput(prompt: string, error?: string, placeholder?: string): Promise<string> {
    return this.ask(
      { error, kind: 'input', message: stripVTControlCharacters(prompt), placeholder },
      (answer) => (typeof answer === 'string' ? answer : new Rejection('Must be text')),
    );
  }

  async promptPressKeyToContinue(message?: string): Promise<void> {
    await this.ask({ kind: 'continue', message: message && stripVTControlCharacters(message) }, () => true);
  }

  /** Secrets and commands of templates are only allowed by the user: a missing or odd answer is asked again */
  async promptSecretsApproval(requests: SecretsApprovalRequest[]): Promise<boolean> {
    return this.askYesNo({
      items: requests.map(({ description, key, usedBy }) => ({ description, key, usedBy })),
      kind: 'approve-secrets',
    });
  }

  async promptTemplateCommandApproval(requests: TemplateCommandApprovalRequest[]): Promise<boolean> {
    return this.askYesNo({
      items: requests.map(({ parameters, reason, resourceId, templates }) => ({
        id: resourceId,
        parameters: parameters.map(({ name, value }) => ({ label: parameterLabel(name), name, value })),
        reason,
        templates,
      })),
      kind: 'approve-commands',
    });
  }

  onSudoPasswordSubmitted(callback: (password: string) => Promise<boolean>): void {
    this.savePassword = callback;
    this.sendSudoState();
  }

  setSudoPasswordCached(): void {
    this.isPasswordSaved = true;
    this.sendSudoState();
  }

  async promptSudo(pluginName: string, data: CommandRequestData): Promise<string | undefined> {
    return this.ask({ canSave: this.savePassword !== undefined, command: data.command, kind: 'sudo', plugin: pluginName }, async (answer) => {
      const { password, save } = (answer ?? {}) as { password?: unknown; save?: unknown };
      if (typeof password !== 'string' || !(await SudoUtils.validate(password))) {
        return new Rejection('That password didn\'t work');
      }

      await SudoUtils.invalidate();
      if (save === true && this.savePassword && await this.savePassword(password)) {
        this.setSudoPasswordCached();
      }

      return password;
    });
  }

  async promptVariableForm(form: VariableForm): Promise<Record<string, unknown>> {
    const state = (answers: Record<string, unknown>) => {
      const fields = form.fields(answers);
      const errors: Record<string, string> = {};
      for (const { name } of fields) {
        const error = form.validate(name, answers[name], answers);
        if (error) errors[name] = error;
      }

      return { errors, fields };
    };

    return this.ask({
      answers: form.initialAnswers,
      fields: form.fields(form.initialAnswers).map((field) => toRunVariableField(field)),
      kind: 'variables',
      location: form.location,
      scope: form.scope,
    }, (answer) => {
      if (!isRecord(answer)) return new Rejection('Must be an object');

      const { errors, fields } = state(answer);
      if (Object.keys(errors).length > 0) return new Rejection(undefined, errors);

      // Answers of fields that aren't shown (anymore) are dropped
      return Object.fromEntries(fields.filter(({ name }) => answer[name] !== undefined).map(({ name }) => [name, answer[name]]));
    }, async (query) => {
      if (query.kind !== 'variables') return undefined;

      const { errors, fields } = state(query.answers);
      return { errors, fields: fields.map((field) => toRunVariableField(field)) };
    });
  }

  /** One variable: a form with one field. The caller checks the answer and asks again. */
  async promptVariable(request: VariablePromptRequest): Promise<unknown> {
    const { error, remembered, ...field } = request;
    const answers = await this.ask({
      answers: {},
      errors: error ? { [request.name]: error } : undefined,
      fields: [toRunVariableField({ ...field, ...(remembered && { remembered: request.default }) })],
      kind: 'variables',
      scope: request.scope,
    }, (answer) => (isRecord(answer) ? answer : new Rejection('Must be an object')));
    return answers[request.name];
  }

  async promptMissingParameters(requests: ResourceMissingParameters[]): Promise<unknown[][]> {
    if (requests.length === 0) return [];

    const fields = requests.map(({ parameters }, idx) => parameters
      .map((parameter, parameterIdx) => ({ parameter, shown: toRunValueField(`${idx}.${parameterIdx}`, parameter) })));

    return this.ask({
      kind: 'values',
      reason: 'missing',
      resources: requests.map(({ resource, sensitiveParameters }, idx) => ({
        config: maskSensitive(resource.parameters, [...sensitiveParameters ?? [], ...resource.sensitiveParameterKeys]),
        fields: fields[idx].map(({ shown }) => shown),
        id: resource.id,
        requiredBy: resource.requiredBy,
        type: resource.type,
      })),
    }, (answer) => {
      if (!isRecord(answer)) return new Rejection('Must be an object');

      const errors: Record<string, string> = {};
      const values = fields.map((resourceFields) => resourceFields.map(({ parameter, shown }) => {
        const checked = checkAnswer({ ...parameter, required: shown.required }, answer[shown.id]);
        if ('error' in checked) {
          errors[shown.id] = checked.error;
          return undefined;
        }

        return checked.value;
      }));

      return Object.keys(errors).length > 0 ? new Rejection(undefined, errors) : values;
    }, async (query) => {
      if (query.kind !== 'suggest') return undefined;

      const [idx, parameterIdx] = query.field.split('.').map(Number);
      const { completions } = fields[idx]?.[parameterIdx]?.parameter ?? {};
      if (!completions) return [];

      // The plugin gets the other values by the name of the parameter
      const entered = Object.fromEntries(fields[idx]
        .filter(({ parameter, shown }) => parameter.path.length === 1 && query.answers[shown.id] !== undefined)
        .map(({ parameter, shown }) => [parameter.path[0], query.answers[shown.id]]));
      const { local, parameter, resourceType } = completions;
      return this.suggestions.get(resourceType, parameter, query.text, undefined, local && (() => local(query.text, entered)));
    });
  }

  async promptUserForValues(resources: ResourceInfo[], promptType: PromptType): Promise<ResourceConfig[]> {
    if (resources.length === 0) return [];

    const fields = resources.map((info, idx) => info.getRequiredParameters().map((parameter, parameterIdx) => {
      const sensitive = info.sensitiveParameters?.some((name) => name === '*' || name === parameter.name) ?? false;
      const shown: RunValueField = {
        description: parameter.description,
        hasSuggestions: false,
        id: `${idx}.${parameterIdx}`,
        label: parameterLabel(parameter.name),
        more: false,
        required: true,
        sensitive,
        type: parameter.type ?? undefined,
        value: sensitive ? undefined : parameter.value ?? undefined,
      };
      return { name: parameter.name, shown };
    }));

    return this.ask({
      kind: 'values',
      reason: promptType === PromptType.DESTROY ? 'identify-destroy' : 'identify-import',
      resources: resources.map(({ type }, idx) => ({
        config: {}, fields: fields[idx].map(({ shown }) => shown), id: type, requiredBy: [], type,
      })),
    }, (answer) => {
      if (!isRecord(answer)) return new Rejection('Must be an object');

      const errors: Record<string, string> = {};
      const configs = resources.map(({ type }, idx) => {
        const parameters: Record<string, unknown> = {};
        for (const { name, shown } of fields[idx]) {
          const checked = checkAnswer({ required: true, type: shown.type }, answer[shown.id]);
          if ('error' in checked) errors[shown.id] = checked.error;
          else parameters[name] = checked.value;
        }

        return ResourceConfig.fromJson({ core: { type }, parameters });
      });

      return Object.keys(errors).length > 0 ? new Rejection(undefined, errors) : configs;
    });
  }

  async promptInitResultSelection(types: string[]): Promise<string[]> {
    return this.ask({ kind: 'select-types', types }, (answer) => (Array.isArray(answer) && answer.every((type) => types.includes(type))
      ? answer as string[]
      : new Rejection('Pick from the list')));
  }

  async displayImportWarning(needValues: string[], ready: string[]): Promise<void> {
    await this.ask({ kind: 'import-warning', needValues, ready }, () => true);
  }

  async promptDestroyItems(request: DestroyItemsRequest): Promise<DestroyItemsSelection> {
    const { canDestroyResource, items, notes, otherItemCount, resourceId, type } = request;
    return this.ask({
      canDestroyResource,
      items: items.map(({ declared, description, label, parameter }) => ({ declared, description, label, parameter })),
      kind: 'destroy-items',
      notes: notes ?? [],
      otherItemCount,
      resourceId,
      type,
    }, (answer) => {
      const { destroyResource, items: picked } = (answer ?? {}) as { destroyResource?: unknown; items?: unknown };
      if (destroyResource === true) {
        return canDestroyResource ? { destroyResource: true, items: [] } : new Rejection(`${type} can't be removed itself`);
      }

      return Array.isArray(picked) && picked.every((idx) => Number.isInteger(idx) && items[idx])
        ? { destroyResource: false, items: [...new Set(picked)].map((idx) => items[idx]) }
        : new Rejection('Pick from the list');
    });
  }

  // ----- The terminal of a command -----

  async setRawMode(): Promise<void> {
    this.hasTerminal = true;
    process.stdin.setRawMode?.(true);
    process.stdin.resume();
    await this.send({ active: true, command: this.terminalCommand, type: 'terminal' });
  }

  async disableRawMode(): Promise<void> {
    this.hasTerminal = false;
    this.terminalCommand = undefined;
    process.stdin.setRawMode?.(false);
    process.stdin.pause();
    await this.send({ active: false, type: 'terminal' });
  }

  /** The user types into the running command: its output is shown as it comes, until they leave or it finishes */
  private async interact(): Promise<void> {
    const command = commandOutputMonitor.currentCommand();
    if (this.hasTerminal || this.leaveCommand || !command?.write) return;

    const left = new Promise<void>((resolve) => { this.leaveCommand = resolve; });
    const onInput = (data: Buffer | string) => command.write!(data.toString());
    const onFinished = (key: string) => { if (key === command.key) this.leaveCommand?.(); };

    ctx.on(Event.COMMAND_FINISHED, onFinished);
    process.stdin.setRawMode?.(true);
    process.stdin.on('data', onInput);
    commandOutputMonitor.attachTo(command);
    await this.send({ active: true, canLeave: true, command: command.command, type: 'terminal' });
    // What it printed before, so its question can be read
    process.stdout.write(commandOutputMonitor.recentLines().join('\r\n'));

    try {
      await left;
    } finally {
      this.leaveCommand = undefined;
      commandOutputMonitor.detachFrom();
      ctx.off(Event.COMMAND_FINISHED, onFinished);
      process.stdin.off('data', onInput);
      process.stdin.setRawMode?.(false);
      process.stdin.pause();
      await this.send({ active: false, type: 'terminal' });
    }
  }

  // ----- Messages of the page -----

  private async onMessage(message: RunMessage): Promise<void> {
    switch (message.type) {
      case 'answer': {
        await this.onAnswer(message.id, message.answer);
        break;
      }

      case 'cancel': {
        this.onCancel();
        break;
      }

      case 'interact': {
        if (message.active) await this.interact();
        else this.leaveCommand?.();
        break;
      }

      case 'query': {
        await this.onQuery(message.id, message.request, message.query);
        break;
      }

      case 'save-password': {
        if (!this.savePassword) {
          this.sendSudoState('Codify asks for the password every time (see codify settings)');
        } else if (await this.savePassword(message.password)) {
          await SudoUtils.invalidate();
          this.setSudoPasswordCached();
        } else {
          this.sendSudoState('That password didn\'t work');
        }

        break;
      }

      case 'stop-command': {
        const command = commandOutputMonitor.currentCommand();
        if (command?.stop) {
          ctx.log(`Stopping "${command.command}"`);
          command.stop();
        }

        break;
      }

      case 'unsupported': {
        const request = this.pending.get(message.id);
        this.pending.delete(message.id);
        request?.fail(new Error(`The dashboard can't show this step yet (${request.kind}). Reload the page, or run the command in a terminal.`));
        break;
      }
    }
  }

  private async onAnswer(id: string, answer: unknown): Promise<void> {
    const request = this.pending.get(id);
    if (!request) return;

    // Taken out while it's checked: a second answer sent meanwhile is ignored
    this.pending.delete(id);
    const rejection = await request.answer(answer);
    if (rejection) {
      this.pending.set(id, request);
      await this.send({ errors: rejection.errors, id, message: rejection.message, type: 'rejected' });
    }
  }

  private async onQuery(id: string, requestId: string, query: RunQuery): Promise<void> {
    try {
      const result = await this.pending.get(requestId)?.query?.(query);
      await this.send({ id, result, type: 'result' });
    } catch (error) {
      await this.send({ error: (error as Error).message, id, type: 'result' });
    }
  }

  /** Sends a request and waits for an answer `check` accepts */
  private ask<T>(
    request: RunRequest,
    check: (answer: unknown) => Promise<Rejection | T> | Rejection | T,
    query?: PendingRequest['query'],
  ): Promise<T> {
    const id = String(++this.requestCount);
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        answer: async (answer) => {
          try {
            const result = await check(answer);
            if (result instanceof Rejection) return result;

            await this.send({ id, type: 'closed' });
            resolve(result);
          } catch (error) {
            reject(error);
          }

          return undefined;
        },
        fail: reject,
        kind: request.kind,
        query,
      });
      void this.send({ id, request, type: 'request' });
    });
  }

  private askYesNo(request: RunRequest): Promise<boolean> {
    return this.ask(request, (answer) => (typeof answer === 'boolean' ? answer : new Rejection('Answer yes or no')));
  }

  private sendSudoState(error?: string): void {
    void this.send({ canSave: this.savePassword !== undefined, error, saved: this.isPasswordSaved, type: 'sudo' });
  }

  // ----- Progress and log -----

  private onProcessStart(name: ProcessName): void {
    this.failedKeys = [];
    this.progress = { label: ProgressLabelMapping[name], name, status: 'running', steps: [] };
    this.sendProgress();
  }

  private onProcessFinish(): void {
    if (this.progress) this.progress.status = 'finished';
    this.sendProgress();
  }

  private onStepStart(name: SubProcessName, additionalName?: string): void {
    const isResource = name === SubProcessName.APPLYING_RESOURCE && additionalName !== undefined;
    this.progress?.steps.push({
      id: name + (additionalName ?? ''),
      label: isResource
        ? parseQualifiedReference(additionalName).ref
        : ProgressLabelMapping[name] + (additionalName ? ` ${additionalName}` : ''),
      ...(isResource && { resourceKey: additionalName }),
      startedAt: Date.now(),
      status: 'running',
    });
    this.sendProgress();
  }

  private onStepFinish(name: SubProcessName, additionalName?: string, status = SubprocessFinishStatus.SUCCESS): void {
    const step = this.progress?.steps.filter((s) => s.id === name + (additionalName ?? '')).at(-1);
    if (!step) return;

    step.status = STEP_STATUS[status];
    if (step.status !== 'skipped') step.durationMs = Date.now() - step.startedAt!;
    if (step.status === 'failed' && step.resourceKey) this.failedKeys.push(step.resourceKey);
    this.sendProgress();
  }

  private sendProgress(): void {
    void this.send({ progress: structuredClone(this.progress), type: 'progress' });
  }

  /** The resource being applied: its output is marked in the log */
  private applyingResource(): string | undefined {
    return this.progress?.steps.filter((step) => step.status === 'running' && step.resourceKey).at(-1)?.resourceKey;
  }

  private onPreview(state: SlowResourceState | null): void {
    if (!state) {
      void this.send({ preview: null, type: 'preview' });
      return;
    }

    const { command, lines, resourceId, slow, startedAt, waitingForInput } = state;
    void this.send({ preview: { command, lines, resourceKey: resourceId, slow, startedAt, waitingForInput }, type: 'preview' });
  }

  private onCommandStarted(command: RunningCommand): void {
    if (command.hasTerminal) {
      this.terminalCommand = command.command;
      if (this.hasTerminal) void this.send({ active: true, command: command.command, type: 'terminal' });
    }
  }

  private onCommandFinished(): void {
    const last = this.commandLines.flush();
    if (last) this.addToLog(`${last}\n`);
  }

  private onOutput(text: string): void {
    // The command the user is typing into
    if (this.leaveCommand) {
      process.stdout.write(text);
      return;
    }

    this.addToLog(stripVTControlCharacters(text));
  }

  /** Output of commands: only of an apply (the checks of a plan are noise), and not twice in verbose runs (OUTPUT has it) */
  private onCommandOutput(data: string): void {
    if (!this.applyingResource() || (VerbosityLevel.get() > 0 && !this.leaveCommand)) return;

    const lines = this.commandLines.push(data);
    if (lines.length > 0) this.addToLog(lines.map((line) => `${line}\n`).join(''));
  }

  /** Sent in batches: commands can print thousands of lines */
  private addToLog(text: string): void {
    const resource = this.applyingResource();
    if (resource !== this.logResource) this.sendLog();
    this.logResource = resource;
    this.log += text;
    this.logTimer ??= setTimeout(() => this.sendLog(), LOG_INTERVAL_MS);
  }

  private sendLog(): void {
    clearTimeout(this.logTimer);
    this.logTimer = undefined;
    if (!this.log) return;

    const text = this.log;
    this.log = '';
    void this.channel.send({ ...(this.logResource && { resourceKey: this.logResource }), text, type: 'log' });
  }

  /** In order: the lines logged before an event are sent before it */
  private send(event: Parameters<RunChannel['send']>[0]): Promise<void> {
    this.sendLog();
    return this.channel.send(event);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
