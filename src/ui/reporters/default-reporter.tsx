import { CommandRequestData } from '@codifycli/schemas';
import { render, type SuspendTerminal, type TerminalSuspension } from 'ink';
import { EventEmitter } from 'node:events';
import React from 'react';
import { stripVTControlCharacters as stripAnsi } from 'node:util';

import { NothingSelectedError, PluginError } from '../../common/errors.js';
import { ApplyResult } from '../../entities/apply-result.js';
import { type Notice } from '../../notices/notice-evaluator.js';
import { ParameterSuggestions } from '../../common/parameter-suggestions.js';
import { ResourceMissingParameters } from '../../entities/missing-parameter.js';
import { Plan, ResourcePlan } from '../../entities/plan.js';
import { ResourceConfig } from '../../entities/resource-config.js';
import { ResourceInfo } from '../../entities/resource-info.js';
import { ctx, Event, ProcessName, SubProcessName, SubprocessFinishStatus } from '../../events/context.js';
import { commandOutputMonitor } from '../../plugins/command-output-monitor.js';
import { FileModificationResult } from '../../generators/index.js';
import { ImportResult } from '../../orchestrators/import.js';
import { parseQualifiedReference, targetLabel } from '../../targets/target.js';
import { sleep } from '../../utils/index.js';
import { coerceParameterValue } from '../../utils/missing-parameters.js';
import { SudoUtils } from '../../utils/sudo.js';
import { DefaultComponent } from '../components/default-component.js';
import { StaticSinkContext } from '../components/static-output.js';
import { ParameterListProps } from '../components/parameter-list/parameter-list.js';
import { ProgressState, ProgressStatus } from '../components/progress/progress-display.js';
import { RenderStatus, store } from '../store/index.js';
import { PromptType, RenderEvent, Reporter } from './reporter.js';
import { chalk } from '../palette.js';
import { describeDestroySelection, type DestroyItemsRequest, type DestroyItemsSelection } from '../../orchestrators/destroy-items.js';
import { type UninstallCandidate, uninstallScanMessage } from '../../orchestrators/uninstall-scan.js';
import type { BrowseItem, BrowseRequest } from '../../browse/browser.js';
import type { TemplateCommandApprovalRequest } from '../../templates/template-command-approval.js';
import { type ApprovalMessage, approvalText, secretsApproval, templateCommandApproval } from '../template-command-formatter.js';
import type { SecretsApprovalRequest } from '../../variables/secrets-approval.js';
import type { VariableForm, VariablePromptRequest } from '../../variables/variable-resolver.js';
import { formatVariableLabel } from '../variable-prompt-formatter.js';
import { readableValue } from '../readable-value.js';
import { SecretRedactor } from '../../utils/secret-redactor.js';
import { type DiagnoseAnswer, type DiagnoseRequest, diagnoseQuestion } from '../../diagnose/diagnose-request.js';
import { VerbosityLevel } from '../../utils/verbosity-level.js';

/** What the SUDO_PROMPT render state shows (SudoPasswordInput) */
type SudoPromptData = {
  attemptCount: number;
  cancellable: boolean;
  hasError: boolean;
  savable: boolean;
  title?: string;
};

// The terminal's alternate screen (like less, fzf or tmux): a separate screen without scrollback. Leaving it brings
// back the normal screen as it was.
const ENTER_ALTERNATE_SCREEN = '\u001B[?1049h\u001B[H';
const EXIT_ALTERNATE_SCREEN = '\u001B[?1049l';
// Set while a prompt is shown on the alternate screen
let onAlternateScreen = false;

// Set when the process exits on its own (Ink unmounts the app then too)
let exiting = false;
process.once('exit', () => {
  exiting = true;
  // Never leave the terminal on the alternate screen (ex: the process is killed while a prompt is shown)
  if (onAlternateScreen) {
    process.stdout.write(EXIT_ALTERNATE_SCREEN);
    onAlternateScreen = false;
  }
});

const ProgressLabelMapping = {
  [ProcessName.TEST]: 'Codify test',
  [ProcessName.APPLY]: 'Codify apply',
  [ProcessName.PLAN]: 'Codify plan',
  [ProcessName.DESTROY]: 'Codify destroy',
  [ProcessName.REFRESH]: 'Codify refresh',
  [ProcessName.IMPORT]: 'Codify import',
  [ProcessName.INIT]: 'Codify init',
  [ProcessName.TERMINATE]: 'Attempting to terminate existing instance',
  [SubProcessName.APPLYING_RESOURCE]: 'Applying resource',
  [SubProcessName.GENERATE_PLAN]: 'Refresh states and generating plan',
  [SubProcessName.INITIALIZE_PLUGINS]: 'Initializing plugins',
  [SubProcessName.PARSE]: 'Parsing configs',
  [SubProcessName.CREATE_ROOT_FILE]: 'Creating root codify file',
  [SubProcessName.VALIDATE]: 'Validating configs',
  [SubProcessName.GET_REQUIRED_PARAMETERS]: 'Getting required parameters',
  [SubProcessName.IMPORT_RESOURCE]: 'Importing resource',
  [SubProcessName.FIND_EXISTING_RESOURCES]: 'Finding existing resources',
  [SubProcessName.SCAN_SYSTEM]: 'Scanning this machine',
  [SubProcessName.RESOLVE_VIRTUAL_RESOURCES]: 'Checking what is already installed',
  [SubProcessName.SET_UP_WSL]: 'Setting up Codify in',
  [SubProcessName.FIND_WSL_DISTRO]: 'Finding the WSL distro',
  [SubProcessName.TEST_INITIALIZE_AND_VALIDATE]: 'Initializing and validating your configs',
  [SubProcessName.TEST_CHECKING_VM_INSTALLED]: 'Checking if VM is installed',
  [SubProcessName.TEST_STARTING_VM]: 'Starting VM',
  [SubProcessName.TEST_COPYING_OVER_CONFIGS_AND_OPENING_TERMINAL]: 'Copying over configs and opening terminal (if a confirmation dialog appears within the VM, please confirm it.)',
  [SubProcessName.TEST_USER_CONTINUE_ON_VM]: 'Done setup! Please continue on the VM UI',
  [SubProcessName.TEST_DELETING_VM]: 'Deleting VM',
}

export class DefaultReporter implements Reporter {
  private renderEmitter = new EventEmitter();
  private inputPromptCount = 0;
  private inkWrite: ((data: string) => void) | null = null;
  private progressState: ProgressState | null = null
  private sudoPasswordSubmittedCallback: ((password: string) => Promise<boolean>) | null = null;
  // The sudo prompt waiting for a password, if any. displayProgress() shows it instead of the progress view
  private pendingSudoPrompt: SudoPromptData | undefined;
  private inkSuspendTerminal: SuspendTerminal | null = null;
  private terminalSuspension: TerminalSuspension | null = null;
  private ctxListeners: Array<[Event, (...args: any[]) => void]> = [];
  private inkApp: null | ReturnType<typeof render> = null;
  // Set by release(): the app was unmounted on purpose, not by Ctrl+C
  private released = false;
  private readonly suggestions = new ParameterSuggestions();
  silent = false;
  rawOutput = false;
  // Rendered inside another Ink app (the chat): prompts that need the whole screen are not available
  private readonly embedded: boolean;
  private attachedToCommand = false;

  /**
   * The reporter's UI when it is embedded in another Ink app (see `options.embedded`). Render it somewhere in the
   * host's tree; it stays empty until the reporter has something to show.
   */
  readonly element: React.ReactElement;

  /**
   * @param options.embedded Don't start an Ink app; the host renders `element` inside its own app instead.
   * @param options.onStaticOutput With `embedded`: receives permanent output (plan, apply result, ...) that would
   *   otherwise be printed through Ink's <Static>, which the host's app owns.
   */
  constructor(options?: { embedded?: boolean; onStaticOutput?: (node: React.ReactNode) => void }) {
    const component = <DefaultComponent
      emitter={this.renderEmitter}
      onSuspendTerminalReady={(suspendTerminal) => { this.inkSuspendTerminal = suspendTerminal; }}
      onWriteReady={(write) => { this.inkWrite = write; }}
    />;

    this.element = options?.onStaticOutput
      ? <StaticSinkContext.Provider value={options.onStaticOutput}>{component}</StaticSinkContext.Provider>
      : component;

    this.embedded = options?.embedded ?? false;
    if (!this.embedded) {
      // Ink takes over stdin (raw mode), so Ctrl+C never reaches the process as SIGINT. The values form and the browser
      // cancel with it; everywhere else DefaultComponent unmounts the app (exitOnCtrlC is off so that those two receive
      // it). The command would wait forever for the prompt it was showing (Node then exits with code 13, "unsettled
      // top-level await"). Exit like an interrupted process. Exiting the process unmounts the app too: no-op then.
      this.inkApp = render(this.element, { exitOnCtrlC: false });
      this.inkApp.waitUntilExit().finally(() => {
        if (!exiting && !this.released) process.exit(130);
      });
    }

    this.onCtx(Event.OUTPUT, (args) => this.log(args));
    this.onCtx(Event.SLOW_RESOURCE, (state) => store.set(store.slowResource, state));
    this.onCtx(Event.COMMAND_PREVIEW, (commands) => store.set(store.commandPreview, commands));
    // The progress view previews the commands: they're only printed in verbose runs (and with sudo)
    ctx.previewsCommands = this.embedded || Boolean(process.stdout.isTTY);
    this.onCtx(Event.PROCESS_START, (name) => this.onProcessStartEvent(name))
    this.onCtx(Event.PROCESS_FINISH, (name) => this.onProcessFinishEvent(name))
    this.onCtx(Event.SUB_PROCESS_START, (name, additionalName) => this.onSubprocessStartEvent(name, additionalName));
    this.onCtx(Event.SUB_PROCESS_FINISH, (name, additionalName, status) => this.onSubprocessFinishEvent(name, additionalName, status));

    this.renderEmitter.on(RenderEvent.SUDO_PASSWORD_TOGGLE, () => {
      this.handleInlineSudoPassword();
    });

    this.renderEmitter.on(RenderEvent.ATTACH_COMMAND, () => {
      this.attachToCommand().catch((error) => ctx.debug(`Unable to attach to the command: ${error}`));
    });

    this.renderEmitter.on(RenderEvent.STOP_COMMAND, () => {
      this.stopCommand();
    });
  }

  /** Stop listening to the global event bus. Only needed by hosts that create more than one reporter per process. */
  dispose(): void {
    for (const [event, listener] of this.ctxListeners) {
      ctx.off(event, listener);
    }

    this.ctxListeners = [];
    this.renderEmitter.removeAllListeners();
  }

  private onCtx(event: Event, listener: (...args: any[]) => void): void {
    ctx.on(event, listener);
    this.ctxListeners.push([event, listener]);
  }

  onSudoPasswordSubmitted(callback: (password: string) => Promise<boolean>): void {
    this.sudoPasswordSubmittedCallback = callback;
  }

  setSudoPasswordCached(): void {
    store.set(store.isSudoPasswordCached, true);
  }

  setSleepPrevented(value: boolean): void {
    store.set(store.isSleepPrevented, value);
  }

  async promptPressKeyToContinue(message?: string): Promise<void> {
    // During an apply the prompt goes in the progress view, under the resource that asks, so it stays clear which
    // resource waits and the progress doesn't disappear
    if (this.getRenderState().status === RenderStatus.PROGRESS) {
      await this.updateStateAndAwaitEvent<void>(
        () => store.set(store.pressKeyPrompt, { message }),
        RenderEvent.PROMPT_RESULT,
      );
      store.set(store.pressKeyPrompt, null);
      return;
    }

    const previousRenderState = this.getRenderState();

    await this.updateStateAndAwaitEvent<boolean>(
      () => this.updateRenderState(RenderStatus.PROMPT_PRESS_KEY_TO_CONTINUE, message),
      RenderEvent.PROMPT_RESULT,
    )

    await this.updateRenderState(previousRenderState.status, previousRenderState.data);
  }

  async displayInitBanner(skipConfirmation?: boolean): Promise<void> {
    if (skipConfirmation) {
      await this.updateRenderState(RenderStatus.DISPLAY_INIT_BANNER);
      return;
    }

    await this.updateStateAndAwaitEvent<boolean>(
      () => this.updateRenderState(RenderStatus.DISPLAY_INIT_BANNER),
      RenderEvent.PROMPT_RESULT,
    )
  }

  async promptVariableForm(form: VariableForm): Promise<Record<string, unknown>> {
    const previousRenderState = this.getRenderState();
    const answers = await this.showOnAlternateScreen(() => this.updateStateAndAwaitEvent<null | Record<string, unknown>>(
      () => this.updateRenderState(RenderStatus.PROMPT_VARIABLE_FORM, form),
      RenderEvent.PROMPT_RESULT,
    ));

    // Cancelled (Ctrl+C or Esc): the command prints "Cancelled." and exits quietly, like the values form
    if (answers === null) {
      await this.hide();
      throw new NothingSelectedError('Cancelled.');
    }

    await this.updateRenderState(previousRenderState.status, previousRenderState.data);

    const sensitive = new Set(form.fields(answers).filter((f) => f.sensitive).map((f) => f.name));
    for (const [name, value] of Object.entries(answers)) {
      ctx.log(`${formatVariableLabel({ name, scope: form.scope })} -> ${sensitive.has(name) ? '********' : JSON.stringify(value)}`);
    }

    return answers;
  }

  asksUserInTerminal(): boolean {
    return !this.embedded && Boolean(process.stdin.isTTY);
  }

  async promptVariable(request: VariablePromptRequest): Promise<unknown> {
    const previousRenderState = this.getRenderState();
    const value = await this.updateStateAndAwaitEvent<unknown>(
      () => this.updateRenderState(RenderStatus.PROMPT_VARIABLE, request),
      RenderEvent.PROMPT_RESULT,
    );

    await this.updateRenderState(previousRenderState.status, previousRenderState.data);
    ctx.log(`${formatVariableLabel(request)} -> ${request.sensitive ? '********' : JSON.stringify(value)}`);
    return value;
  }

  async promptBrowse(request: BrowseRequest): Promise<BrowseItem[] | null> {
    // The chat drives its own UI, and without a terminal there are no keys to read
    if (this.embedded || !process.stdin.isTTY) {
      return null;
    }

    const previousRenderState = this.getRenderState();
    const items = await this.showOnAlternateScreen(() => this.updateStateAndAwaitEvent<BrowseItem[] | null>(
      () => this.updateRenderState(RenderStatus.PROMPT_BROWSER, request),
      RenderEvent.PROMPT_RESULT,
    ));

    // Cancelled: only a message or the error follows, so the progress isn't shown again
    if (!items || items.length === 0) {
      await this.hide();
      return null;
    }

    await this.updateRenderState(previousRenderState.status, previousRenderState.data);
    for (const item of items) {
      ctx.log(item.kind === 'template'
        ? `Template -> ${item.template.fullName}`
        : (item.kind === 'setup' ? `Setup -> ${item.setup.name}` : `Resource -> ${item.resource.type}`));
    }

    return items;
  }

  async promptDestroyItems(request: DestroyItemsRequest): Promise<DestroyItemsSelection | null> {
    // The chat drives its own UI, and without a terminal there are no keys to read
    if (this.embedded || !process.stdin.isTTY) {
      return null;
    }

    const previousRenderState = this.getRenderState();
    const selection = await this.showOnAlternateScreen(() => this.updateStateAndAwaitEvent<DestroyItemsSelection>(
      () => this.updateRenderState(RenderStatus.PROMPT_DESTROY_ITEMS, request),
      RenderEvent.PROMPT_RESULT,
    ));

    await this.updateRenderState(previousRenderState.status, previousRenderState.data);
    ctx.log(`${request.resourceId}: remove -> ${describeDestroySelection(request, selection)}`);

    return selection;
  }

  async promptUninstallScan(): Promise<boolean | null> {
    // The chat drives its own UI, and without a terminal there are no keys to read
    if (this.embedded || !process.stdin.isTTY) {
      return null;
    }

    return this.promptApproval(uninstallScanMessage());
  }

  async promptOsMismatch(message: ApprovalMessage): Promise<boolean | null> {
    if (this.embedded || !process.stdin.isTTY) {
      return null;
    }

    return this.promptApproval(message);
  }

  async promptUninstallSelection(candidates: UninstallCandidate[]): Promise<string[]> {
    const previousRenderState = this.getRenderState();
    const selected = await this.showOnAlternateScreen(() => this.updateStateAndAwaitEvent<string[]>(
      () => this.updateRenderState(RenderStatus.PROMPT_UNINSTALL_SELECTION, candidates),
      RenderEvent.PROMPT_RESULT,
    ));

    await this.updateRenderState(previousRenderState.status, previousRenderState.data);
    ctx.log(`Uninstall -> ${selected.length > 0 ? selected.join(', ') : 'nothing'}`);

    return selected;
  }

  async promptInput(prompt: string, error?: string, placeholder?: string): Promise<string> {
    return this.updateStateAndAwaitEvent<string>(
      // A new id each time: the field starts empty again when the question is asked again (ex: after an error)
      () => this.updateRenderState(RenderStatus.PROMPT_INPUT, { error, id: ++this.inputPromptCount, placeholder, prompt }),
      RenderEvent.PROMPT_RESULT,
    )
  }

  async displayProgress(): Promise<void> {
    // The progress view is drawn again from flows that don't know about the sudo prompt (taking the terminal back after
    // a command that had it, while the plugin already asks for root for its next one). A prompt waiting for a password
    // stays on screen: hidden, the apply would wait forever
    if (this.pendingSudoPrompt) {
      await this.updateRenderState(RenderStatus.SUDO_PROMPT, this.pendingSudoPrompt);
      return;
    }

    await this.updateRenderState(RenderStatus.PROGRESS);

    // A prompt shown while the progress view was being drawn (updateRenderState waits between its steps)
    if (this.pendingSudoPrompt) {
      await this.updateRenderState(RenderStatus.SUDO_PROMPT, this.pendingSudoPrompt);
    }
  }

  async hide(): Promise<void> {
    // Wait for the cleared frame to commit before the caller writes to stdout
    await this.setRenderStateAndWaitForCommit({ status: RenderStatus.NOTHING, data: null });
  }

  async setRawMode(): Promise<void> {
    this.rawOutput = true;
    // Hand the terminal to the PTY session (e.g. `gh auth login`): Ink flushes and erases its frame, stops
    // rendering, and fully releases stdin (raw mode off, 'readable' listener removed) until resumed.
    if (this.inkSuspendTerminal && !this.terminalSuspension) {
      this.terminalSuspension = await this.inkSuspendTerminal();
    }

    process.stdin.setRawMode(true);
    // Make sure the cursor is visible while we're waiting on stdin from the user.
    if (process.stdout.isTTY) {
      process.stdout.write('\u001B[?25h');
    }
  }

  async disableRawMode(): Promise<void> {
    this.rawOutput = false;
    process.stdin.setRawMode(false);

    // Wait for the terminal to settle before Ink takes it back.
    await sleep(200);

    // Ink re-enables raw mode for its own input hooks, re-hides the cursor and forces a full redraw
    const suspension = this.terminalSuspension;
    this.terminalSuspension = null;
    await suspension?.resume();
    await this.displayProgress();
  }

  async displayImportWarning(requiresParameters: string[], noParametersRequired: string[]): Promise<void> {
    await this.updateStateAndAwaitEvent<boolean>(
      () => this.updateRenderState(RenderStatus.IMPORT_PROMPT_WARNING, { requiresParameters, noParametersRequired }),
      RenderEvent.PROMPT_RESULT
    )
  }

  async promptUserForValues(resources: Array<ResourceInfo>, promptType: PromptType): Promise<ResourceConfig[]> {
    if (resources.length === 0) {
      return [];
    }

    const action = promptType === PromptType.DESTROY ? 'destroy' : 'import';
    const values = await this.promptParameterList({
      title: `Identify which instance to ${action}`,
      subtitle: `These resources can have multiple instances. Fill in the values that identify the one to ${action}.`,
      resources: resources.map((info) => {
        const sensitiveParameters = info.sensitiveParameters ?? [];
        return {
          id: info.type,
          config: { type: info.type },
          sensitiveKeys: sensitiveParameters,
          fields: info.getRequiredParameters().map((parameter) => ({
            path: [parameter.name],
            type: parameter.type ?? undefined,
            description: parameter.description,
            sensitive: sensitiveParameters.includes('*') || sensitiveParameters.includes(parameter.name),
            initialValue: toInputValue(parameter.value),
          })),
        };
      }),
    });

    // Values are flattened in the order of the resources and their parameters
    let offset = 0;
    return resources.map((info) => {
      const parameters = Object.fromEntries(info.getRequiredParameters().map((parameter) => [
        parameter.name,
        coerceParameterValue(values[offset++], parameter.type ?? undefined),
      ]));

      return ResourceConfig.fromJson({ core: { type: info.type }, parameters });
    });
  }

  async promptMissingParameters(requests: ResourceMissingParameters[]): Promise<unknown[][]> {
    if (requests.length === 0) {
      return [];
    }

    const values = await this.promptParameterList({
      title: 'Some values are missing from your config',
      subtitle: 'They are only used for this run and will not be saved to your config.',
      // Each resource is shown in full so the user has the context of what each value is for
      resources: requests.map(({ resource, parameters, sensitiveParameters }) => ({
        id: resource.id,
        config: { ...resource.core(), ...resource.parameters },
        sensitiveKeys: sensitiveParameters,
        requiredBy: resource.requiredBy,
        fields: parameters.map((parameter) => ({
          path: parameter.path,
          label: parameter.label.split(' › ').at(-1),
          type: parameter.type,
          itemsType: parameter.itemsType,
          description: parameter.description,
          sensitive: parameter.sensitive,
          optional: parameter.reason === 'optional',
          completions: parameter.completions,
          enum: parameter.enum,
          rules: parameter.rules,
          form: parameter.form,
          more: parameter.more,
          placeholder: parameter.default === undefined ? undefined : readableValue(parameter.default),
        })),
      })),
      suggest: (field, query, signal, entered) => {
        const { completions } = field;
        if (!completions) {
          return Promise.resolve([]);
        }

        const local = completions.local ? () => completions.local!(query, entered) : undefined;
        return this.suggestions.get(completions.resourceType, completions.parameter, query, signal, local);
      },
    });

    // Rows are flattened in request order. Reshape back into one list per resource.
    let offset = 0;
    return requests.map(({ parameters }) => {
      const resourceValues = values.slice(offset, offset + parameters.length);
      offset += parameters.length;
      return resourceValues;
    });
  }

  /** Shows the parameter list and resolves with one value per field (as typed). Throws if the user cancels. */
  private async promptParameterList(props: Omit<ParameterListProps, 'onCancel' | 'onSubmit'>): Promise<string[]> {
    const prevRenderState = this.getRenderState();

    const values = await this.showOnAlternateScreen(() => this.updateStateAndAwaitEvent<null | string[]>(
      () => this.updateRenderState(RenderStatus.PROMPT_PARAMETER_LIST, props),
      RenderEvent.PROMPT_PARAMETER_LIST_RESULT,
    ));

    // Cancelled (Ctrl+C): `codify install` / `apply` exit quietly, like closing the browser. Only a message or the error
    // follows, so the progress isn't shown again.
    if (values === null) {
      await this.hide();
      throw new NothingSelectedError('Cancelled.');
    }

    await this.updateRenderState(prevRenderState.status, prevRenderState.data);

    return values;
  }

  async displayImportResult(importResult: ImportResult, showConfigs: boolean): Promise<void> {
    store.set(store.progressState, null);
    this.progressState = null;

    // Imported values can contain the values of secrets: only masked copies are shown
    const shown: ImportResult = SecretRedactor.isActive
      ? {
        result: importResult.result.map((r) => ResourceConfig.fromJson(SecretRedactor.redactValue(r.toJson()))),
        errors: importResult.errors.map((e) => SecretRedactor.redact(e)),
      }
      : importResult;
    await this.updateRenderState(RenderStatus.DISPLAY_IMPORT_RESULT, { importResult: shown, showConfigs });
  }

  async promptSudo(pluginName: string, data: CommandRequestData): Promise<string | undefined> {
    // The prompt names the command, and `Running command: sudo ...` is printed when it runs
    const title = `Plugin: "${pluginName}" requires root access to run command: "sudo ${data.command}"`;

    // Saving is only offered when a cache is registered (i.e. not in secure mode)
    const savable = this.sudoPasswordSubmittedCallback !== null;
    const result = await this.promptSudoPassword({ title, cancellable: false, savable });

    if (result?.save) {
      const isValid = await this.sudoPasswordSubmittedCallback!(result.password);
      if (isValid) {
        store.set(store.isSudoPasswordCached, true);
      }
    }

    await this.displayProgress();
    return result?.password;
  }

  async displayPlan(plan: Plan): Promise<void> {
    store.set(store.planChanges, plan.filterNoopResources().resources.length);
    // The progress view groups the resource rows by environment like the plan (Windows hosts)
    this.groupsProgressByTarget = plan.filterNoopResources().hasMultipleTargets;
    await this.updateRenderState(RenderStatus.DISPLAY_PLAN, plan);
  }

  async displayMessage(message: string) {
     await this.updateRenderState(RenderStatus.DISPLAY_MESSAGE, message);
  }

  async promptInitResultSelection(availableTypes: string[]): Promise<string[]> {
    return this.updateStateAndAwaitEvent(
      () => this.updateRenderState(RenderStatus.PROMPT_INIT_RESULT_SELECTION, availableTypes),
      RenderEvent.PROMPT_RESULT,
    )
  }

  async promptConfirmation(message: string): Promise<boolean> {
    const result = await this.updateStateAndAwaitEvent<boolean>(
      () => this.updateRenderState(RenderStatus.PROMPT_CONFIRMATION, message),
      RenderEvent.PROMPT_RESULT
    )

    ctx.log(result ? `${message} -> "Yes"` : `${message} -> "No"`)

    return result;
  }

  async promptSecretsApproval(requests: SecretsApprovalRequest[]): Promise<boolean> {
    return this.promptApproval(secretsApproval(requests));
  }

  async promptTemplateCommandApproval(requests: TemplateCommandApprovalRequest[]): Promise<boolean> {
    return this.promptApproval(templateCommandApproval(requests));
  }

  /** An approval as a step (what needs approval behind the gutter, then the question). Restores the screen after. */
  private async promptApproval(message: ApprovalMessage): Promise<boolean> {
    const previousRenderState = this.getRenderState();
    const approved = await this.updateStateAndAwaitEvent<boolean>(
      () => this.updateRenderState(RenderStatus.PROMPT_APPROVAL, message),
      RenderEvent.PROMPT_RESULT,
    );

    ctx.log(`${approvalText(message)} -> "${approved ? 'Yes' : 'No'}"`);
    await this.updateRenderState(previousRenderState.status, previousRenderState.data);

    return approved;
  }

  async promptDiagnose(request: DiagnoseRequest): Promise<DiagnoseAnswer | null> {
    // Embedded in the chat (the agent is already there) or without a terminal to start the chat in
    if (this.embedded || !process.stdin.isTTY || !process.stdout.isTTY) return null;

    const answer = await this.updateStateAndAwaitEvent<DiagnoseAnswer>(
      () => this.updateRenderState(RenderStatus.PROMPT_DIAGNOSE, request),
      RenderEvent.PROMPT_RESULT,
    );
    ctx.debug(`${diagnoseQuestion(request)} -> "${answer}"`);
    await this.hide();
    return answer;
  }

  async release(): Promise<void> {
    if (this.released) return;
    await this.hide();
    this.released = true;
    this.inkApp?.unmount();
    await this.inkApp?.waitUntilExit().catch(() => {});
    this.inkApp = null;
    this.dispose();
  }

  async promptOptions(message:string, options:string[]): Promise<number> {
    const prevRenderState = this.getRenderState();

    const result = await this.updateStateAndAwaitEvent<string>(
      () => this.updateRenderState(RenderStatus.PROMPT_OPTIONS, { message, options }),
      RenderEvent.PROMPT_RESULT
    )

    ctx.log(`${message} -> "${result}"`)

    await this.updateRenderState(prevRenderState.status, prevRenderState.data);

    return options.indexOf(result);
  }

  async displayFileModifications(diff: Array<{ file: string; modification: FileModificationResult}>): Promise<void> {
    await this.updateRenderState(RenderStatus.DISPLAY_FILE_MODIFICATION, diff);
  }

  async displayApplyComplete(result: ApplyResult): Promise<void> {
    await this.updateRenderState(RenderStatus.APPLY_COMPLETE, result);
  }

  async displayNotices(notices: Notice[]): Promise<void> {
    await this.updateRenderState(RenderStatus.DISPLAY_NOTICES, notices);
  }

  async displayPluginError(error: PluginError): Promise<void> {
    await this.updateRenderState(RenderStatus.PLUGIN_ERROR, [error.message]);
  }

  /** Progress steps ("Parsing configs started") repeat what the spinners show: printed without a terminal or when verbose */
  private logStep(message: string): void {
    if (!ctx.previewsCommands || VerbosityLevel.get() > 0) ctx.log(message);
  }

  private log(log: string): void {
    if (this.silent) return;

    if (this.rawOutput) {
      // Bypass Ink entirely in raw mode — Ink's buffer can split or mangle OSC
      // escape sequences (e.g. \x1b]) that interactive tools like `gh auth login`
      // rely on for terminal capability probing.
      process.stdout.write(log);
    } else {
      // Dim: progress messages and command output are background detail, the accent is for what needs attention
      this.inkWrite?.(chalk.dim(stripAnsi(log)));
    }
  }

  /**
   * Hands the terminal to the command of a slow resource: its output is shown as it comes and keystrokes are sent to
   * it, until Ctrl+] or until the command finishes. Ctrl+C goes to the command.
   */
  private async attachToCommand(): Promise<void> {
    const command = commandOutputMonitor.currentCommand();
    if (this.attachedToCommand || !command?.write) {
      return;
    }

    this.attachedToCommand = true;
    try {
      await this.setRawMode();

      const recentLines = commandOutputMonitor.recentLines();
      process.stdout.write('\n' + chalk.yellow.bold(`Interacting with "${command.command}" (plugin: ${command.pluginName}).`)
        + chalk.yellow(' Codify never asks for your sudo password here. Ctrl+] to go back.') + '\n'
        + (recentLines.length > 0 ? recentLines.join('\n') : ''));

      commandOutputMonitor.attachTo(command);
      await new Promise<void>((resolve) => {
        const done = () => {
          process.stdin.off('data', onInput);
          ctx.off(Event.COMMAND_FINISHED, onFinished);
          resolve();
        };

        const onInput = (data: Buffer | string) => {
          const text = data.toString();
          const detachAt = text.indexOf('\u001D'); // Ctrl+]
          if (detachAt === -1) {
            command.write!(text);
            return;
          }

          if (detachAt > 0) {
            command.write!(text.slice(0, detachAt));
          }

          done();
        };

        const onFinished = (key: string) => {
          if (key === command.key) {
            done();
          }
        };

        process.stdin.on('data', onInput);
        ctx.on(Event.COMMAND_FINISHED, onFinished);
      });
    } finally {
      commandOutputMonitor.detachFrom();
      process.stdout.write('\n');
      await this.disableRawMode();
      this.attachedToCommand = false;
    }
  }

  private stopCommand(): void {
    const command = commandOutputMonitor.currentCommand();
    if (!command?.stop) {
      return;
    }

    this.note(`Stopping "${command.command}"`);
    command.stop();
  }

  private note(message: string): void {
    if (this.silent) return;

    const line = chalk.dim(`${stripAnsi(message)}\n`);
    if (this.rawOutput) {
      process.stdout.write(line);
    } else {
      this.inkWrite?.(line);
    }
  }

  private onProcessStartEvent(name: ProcessName): void {
    const label = ProgressLabelMapping[name];

    this.progressState = {
      label: label + '...',
      name,
      status: ProgressStatus.IN_PROGRESS,
      subProgresses: [],
    };

    this.logStep(`${label} started`)
    store.set(store.progressState, this.progressState);
  }

  private onProcessFinishEvent(name: ProcessName): void {
    const label = ProgressLabelMapping[name];
    this.logStep(`${label} finished successfully`)

    this.progressState!.status = ProgressStatus.FINISHED;
    store.set(store.progressState, structuredClone(this.progressState));
  }

  private groupsProgressByTarget = false;

  private onSubprocessStartEvent(name: SubProcessName, additionalName?: string): void {
    const label = ProgressLabelMapping[name] + (additionalName ? ' ' + additionalName : '');
    this.logStep(`${label} started`)

    // Windows hosts: resources are keyed with their target (wsl:git). The row shows the id under its environment.
    const { ref, target } = name === SubProcessName.APPLYING_RESOURCE && additionalName
      ? parseQualifiedReference(additionalName)
      : { ref: additionalName, target: undefined };

    this.progressState?.subProgresses?.push({
      label: target ? `${ProgressLabelMapping[name]} ${ref}` : label,
      ...(target && this.groupsProgressByTarget && { group: targetLabel(target) }),
      name: name + (additionalName ?? ''),
      // Resource applies show how long they take
      startedAt: name === SubProcessName.APPLYING_RESOURCE ? Date.now() : undefined,
      status: ProgressStatus.IN_PROGRESS,
    });
    store.set(store.progressState, structuredClone(this.progressState));
  }

  private onSubprocessFinishEvent(name: SubProcessName, additionalName?: string, status: SubprocessFinishStatus = SubprocessFinishStatus.SUCCESS): void {
    const label = ProgressLabelMapping[name] + (additionalName ? ' ' + additionalName : '');

    const subProgress = this.progressState
      ?.subProgresses
      ?.find((p) => p.name === name + (additionalName ?? ''));

    if (!subProgress) {
      return;
    }

    if (subProgress.startedAt !== undefined && status !== SubprocessFinishStatus.SKIPPED) {
      subProgress.durationMs = Date.now() - subProgress.startedAt;
    }

    if (status === SubprocessFinishStatus.FAILED) {
      subProgress.status = ProgressStatus.FAILED;
      this.logStep(`${label} failed`);
    } else if (status === SubprocessFinishStatus.SKIPPED) {
      subProgress.status = ProgressStatus.SKIPPED;
      this.logStep(`${label} skipped`);
    } else {
      subProgress.status = ProgressStatus.FINISHED;
      this.logStep(`${label} finished successfully`);
    }

    store.set(store.progressState, structuredClone(this.progressState));
  }

  private async handleInlineSudoPassword(): Promise<void> {
    const result = await this.promptSudoPassword({ cancellable: true, savable: false });

    if (result != null) {
      const isValid = await (this.sudoPasswordSubmittedCallback?.(result.password) ?? Promise.resolve(false));
      if (isValid) {
        store.set(store.isSudoPasswordCached, true);
      }
    }

    await this.displayProgress();
  }

  // Shared prompt loop for both inline (cancellable) and blocking (non-cancellable) sudo password entry.
  // Returns the validated password and whether the user chose to save it, or undefined if the user cancelled
  // (only possible when cancellable=true).
  private async promptSudoPassword(
    opts: { title?: string; cancellable: boolean; savable: boolean }
  ): Promise<{ password: string; save: boolean } | undefined> {
    const { title, cancellable, savable } = opts;
    let hasError = false;
    let attemptCount = 0;

    let prompt: SudoPromptData | undefined;
    try {
      while (true) {
        attemptCount++;
        prompt = { attemptCount, hasError, cancellable, savable, title };
        this.pendingSudoPrompt = prompt;
        const result = (await Promise.all([
          this.updateRenderState(RenderStatus.SUDO_PROMPT, prompt),
          Promise.race([
            this.awaitEvent<{ password: string; save: boolean }>(RenderEvent.SUDO_PROMPT_RESULT),
            ...(cancellable
              ? [this.awaitEvent<'cancel'>(RenderEvent.SUDO_PASSWORD_CANCEL).then(() => Symbol.for('cancel'))]
              : []),
          ]),
        ])).at(1) as { password: string; save: boolean } | symbol;

        if (result === Symbol.for('cancel')) {
          return undefined;
        }

        const { password, save } = result as { password: string; save: boolean };
        const isValid = await SudoUtils.validate(password);

        if (isValid) {
          await SudoUtils.invalidate();
          return { password, save };
        }

        hasError = true;
      }
    } finally {
      // Another prompt may have replaced this one (the inline prompt and a plugin's request at the same time)
      if (this.pendingSudoPrompt === prompt) {
        this.pendingSudoPrompt = undefined;
      }
    }
  }

  private getRenderState(): { status: RenderStatus, data: any } {
    return store.get(store.renderState) as { status: RenderStatus, data: any };
  }

  /**
   * Update the render state. We need to make this async because there is currently a weird bug where if we switch the
   * layout too quickly then it can potentially crash with a memory error. We first switch to empty, wait 50ms and the
   * render the next state
   * @param status
   * @param data
   * @private
   */
  private async updateRenderState(status: RenderStatus | null, data?: unknown): Promise<void> {
    const current = this.getRenderState();
    if (current?.status !== status) {
      await this.setRenderStateAndWaitForCommit({ status: RenderStatus.NOTHING, data: null });
      await sleep(50);
    }

    await this.setRenderStateAndWaitForCommit({ status, data });
  }

  /**
   * Since React 19, updates coming from outside React (our store) are no longer committed synchronously; React
   * schedules them for later. Callers often follow a display call with process.exit(), which unmounts Ink before a
   * pending update is ever rendered. So wait until DefaultComponent reports that the new state has been committed.
   * Once committed, Ink flushes the frame to stdout on exit. The timeout guards against waiting forever if Ink is not
   * rendering (e.g. it was never mounted).
   */
  private async setRenderStateAndWaitForCommit(state: { status: RenderStatus | null; data: unknown }): Promise<void> {
    const committed = new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.renderEmitter.off(RenderEvent.RENDER_STATE_COMMITTED, done);
        resolve();
      };

      const timer = setTimeout(done, 250);
      // React applies updates in order, so any commit after this point includes (or supersedes) this state
      this.renderEmitter.on(RenderEvent.RENDER_STATE_COMMITTED, done);
    });

    store.set(store.renderState, state);
    await committed;
  }

  /**
   * Shows a prompt on the terminal's alternate screen, like less, fzf or tmux: full screen prompts (the browser, the
   * values and variable forms, the destroy items list) don't leave their frames in the scrollback, can use the whole
   * terminal and resizing can't leave copies behind. Ink's frame is cleared before each switch, so it never erases
   * lines of the other screen; it renders nothing when the prompt is done and the caller shows what comes next on the
   * normal screen. Only for the reporter's own app in a terminal (the chat owns its screen).
   */
  private async showOnAlternateScreen<T>(show: () => Promise<T>): Promise<T> {
    const suspendTerminal = this.inkSuspendTerminal;
    if (this.embedded || !suspendTerminal || !process.stdout.isTTY || onAlternateScreen) {
      return show();
    }

    // Nothing of the live area (the spinners) is copied to the alternate screen
    await this.hide();
    // Ink flushes and erases its frame, the screen switches, then Ink draws again from scratch
    await suspendTerminal(async () => {
      process.stdout.write(ENTER_ALTERNATE_SCREEN);
    });
    onAlternateScreen = true;

    try {
      return await show();
    } finally {
      // Leave an empty frame behind: Ink's next frame on the normal screen starts where it left off
      await this.hide();
      await suspendTerminal(async () => {
        process.stdout.write(EXIT_ALTERNATE_SCREEN);
      });
      onAlternateScreen = false;
    }
  }

  // This is needed if we await any prompts. It makes the UI feel a lot more fluid since the await is no longer blocking
  private async updateStateAndAwaitEvent<T>(fn: () => void, eventName: string): Promise<T> {
    return (await Promise.all([
      fn(),
      this.awaitEvent(eventName)
    ])).at(1) as T;
  }

  private awaitEvent<T>(name: string): Promise<T> {
    return new Promise((resolve) => {
      this.renderEmitter.once(name, resolve)
    });
  }
}

/** Converts a pre-filled value (ex: from the existing config) into the text shown in the input */
function toInputValue(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  if (typeof value === 'string') {
    return value;
  }

  if (Array.isArray(value) && value.every((v) => ['boolean', 'number', 'string'].includes(typeof v))) {
    return value.join(', ');
  }

  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}
