import { CommandRequestData } from '@codifycli/schemas';

import { PluginError } from '../../common/errors.js';
import { ApplyResult } from '../../entities/apply-result.js';
import { type Notice } from '../../notices/notice-evaluator.js';
import { ResourceMissingParameters } from '../../entities/missing-parameter.js';
import { Plan } from '../../entities/plan.js';
import { ResourceConfig } from '../../entities/resource-config.js';
import { ResourceInfo } from '../../entities/resource-info.js';
import { FileModificationResult } from '../../generators/index.js';
import { ImportResult } from '../../orchestrators/import.js';
import type { DestroyItemsRequest, DestroyItemsSelection } from '../../orchestrators/destroy-items.js';
import type { UninstallCandidate } from '../../orchestrators/uninstall-scan.js';
import type { BrowseItem, BrowseRequest } from '../../browse/browser.js';
import type { DiagnoseAnswer, DiagnoseRequest } from '../../diagnose/diagnose-request.js';
import type { TemplateCommandApprovalRequest } from '../../templates/template-command-approval.js';
import type { SecretsApprovalRequest } from '../../variables/secrets-approval.js';
import type { VariableForm, VariablePromptRequest } from '../../variables/variable-resolver.js';
import { DebugReporter } from './debug-reporter.js';
import { DefaultReporter } from './default-reporter.js';
import { JsonReporter } from './json-reporter.js';
import { PlainReporter } from './plain-reporter.js';
import { StubReporter } from './stub-reporter.js';
import type { CommandOutcome } from '../../telemetry/run-stats.js';
import type { ApprovalMessage } from '../template-command-formatter.js';

export enum RenderEvent {
  LOG = 'log',
  PROGRESS_UPDATE = 'progressUpdate',
  PROMPT_RESULT = 'promptConfirmation',
  PROMPT_SUDO = 'promptSudo',
  DISABLE_SUDO_PROMPT = 'disableSudoPrompt',
  PROMPT_PARAMETER_LIST_RESULT = 'promptParameterListResult',
  PROMPT_SUDO_ERROR = 'promptSudoError',
  PROMPT_SUDO_GRANTED = 'promptSudoGranted',
  SUDO_PROMPT_RESULT = 'promptSudoResult',
  STATE_TRANSITION = 'stateTransition',
  SUDO_PASSWORD_TOGGLE = 'sudoPasswordToggle',
  SUDO_PASSWORD_CANCEL = 'sudoPasswordCancel',
  RENDER_STATE_COMMITTED = 'renderStateCommitted',
  /** Interact with (type into) the command of a slow resource */
  ATTACH_COMMAND = 'attachCommand',
  /** Stop the command of a slow resource */
  STOP_COMMAND = 'stopCommand',
}

/**
 * Reporter to component (ink) communication is designed to be a state machine.
 */
export enum RenderState { // TODO: instead of having GENERATE_PLAN and APPLYING be separate states, they should be the same state. Because they cause the UI to behave in the same way
  GENERATING_PLAN,
  DISPLAY_PLAN,
  PROMPT_CONFIRMATION,
  APPLYING,
  APPLY_COMPLETE,
  DISPLAY_IMPORT_RESULT,
  APPLY_VALIDATION_ERROR,
}

export enum PromptType {
  IMPORT,
  DESTROY,
  CREATE,
}

export interface Reporter {
  silent: boolean;

  displayPlan(plan: Plan): Promise<void>

  displayInitBanner(skipConfirmation?: boolean): Promise<void>

  displayProgress(): Promise<void>;

  hide(): Promise<void>;

  promptInitResultSelection(availableTypes: string[]): Promise<string[]>;

  promptInput(prompt: string, error?: string, placeholder?: string): Promise<string>;

  promptConfirmation(message: string): Promise<boolean>

  /**
   * Asks the user to approve commands (e.g. actions) that come from templates. Resolves false if the user declines.
   * Non interactive reporters must not approve automatically (--auto-approve-all exists for that).
   */
  promptTemplateCommandApproval(requests: TemplateCommandApprovalRequest[]): Promise<boolean>

  /**
   * Asks the user to approve the saved secrets a run is about to use. Resolves false if the user declines.
   * Non interactive reporters must not approve automatically (--auto-approve-all exists for that).
   */
  promptSecretsApproval(requests: SecretsApprovalRequest[]): Promise<boolean>

  promptOptions(message: string, options: string[]): Promise<number>;

  promptSudo(pluginName: string, data: CommandRequestData): Promise<string | undefined>;

  promptUserForValues(resources: Array<ResourceInfo>, promptType: PromptType): Promise<ResourceConfig[]>;

  promptPressKeyToContinue(message?: string): Promise<void>;

  /**
   * Prompt for values that are missing from the config (missing required keys and dashboard placeholders).
   * Returns one answer per parameter: answers[i][j] is the value for requests[i].parameters[j].
   */
  promptMissingParameters(requests: ResourceMissingParameters[]): Promise<unknown[][]>;

  /**
   * Asks for the value of a variable. Resolves the raw answer (text, a boolean, an option or a list of options) or
   * undefined to use the default. The answer is converted and validated by the caller, which asks again with
   * `request.error` set if it isn't valid.
   */
  promptVariable(request: VariablePromptRequest): Promise<unknown>;

  /**
   * Optional: true when the variables are asked to the user in the terminal (not answered by defaults, a script or the
   * chat). Only then are previous answers offered as defaults (see RememberedAnswers).
   */
  asksUserInTerminal?(): boolean;

  /**
   * Optional: asks for all the variables of a file on a single screen (see VariableForm). Resolves the raw answers by
   * variable name. Reporters without it ask for the variables one by one with promptVariable.
   */
  promptVariableForm?(form: VariableForm): Promise<Record<string, unknown>>;

  /**
   * Optional: lets the user browse and search setups, templates and resources and pick one, or several in select mode
   * (codify browse, codify install without arguments or with a name that isn't found, codify apply / plan without a file: setups only). Resolves the
   * picks in the order they were made, or null if the user cancels or the browser can't be shown here. Reporters
   * without it (not interactive) keep the error.
   */
  promptBrowse?(request: BrowseRequest): Promise<BrowseItem[] | null>;

  /**
   * Optional: before destroying a resource that manages a list of items (ex: homebrew formulae), asks which items to
   * remove or whether to remove the resource itself. Resolves null to destroy the resource as before (ex: can't ask
   * here). Reporters without it (not interactive) destroy the resource.
   */
  promptDestroyItems?(request: DestroyItemsRequest): Promise<DestroyItemsSelection | null>;

  /**
   * Optional: codify uninstall without targets. Explains the scan and asks whether to run it. Resolves null when it
   * can't ask here (no terminal, embedded in the chat). Reporters without it keep the error asking for targets.
   */
  promptUninstallScan?(): Promise<boolean | null>;

  /**
   * Optional: `codify install` (or the browser) picked templates that aren't made for this OS (`TemplateOsCheck`).
   * Resolves whether to continue anyway, or null when it can't ask here (then the run continues).
   */
  promptOsMismatch?(message: ApprovalMessage): Promise<boolean | null>;

  /**
   * Optional: after the scan of codify uninstall, lists what was found with checkboxes (nothing ticked) and resolves
   * the types the user ticked.
   */
  promptUninstallSelection?(candidates: UninstallCandidate[]): Promise<string[]>;

  /**
   * Optional: after an apply or destroy with failures, asks whether to diagnose them with the Codify agent. Resolves
   * null when it can't ask here (no terminal, embedded in the chat). Reporters without it never offer it.
   */
  promptDiagnose?(request: DiagnoseRequest): Promise<DiagnoseAnswer | null>;

  /**
   * Optional: stops drawing for good and gives the terminal back (unmounts the UI), so another full screen app can take
   * it (the chat started by a diagnosis). The reporter can't be used after.
   */
  release?(): Promise<void>;

  /** Optional: asks to be told when the user gives a sudo password to keep for the run (not called in secure mode) */
  onSudoPasswordSubmitted?(callback: (password: string) => Promise<boolean>): void;

  /** Optional: the run already has the sudo password */
  setSudoPasswordCached?(): void;

  /** Optional: whether the computer is kept awake during the run */
  setSleepPrevented?(value: boolean): void;

  /** Optional: shows an error that ends the command. Reporters without it get it printed on the terminal. */
  displayError?(error: Error): Promise<void>;

  /** Optional: the command is over (called once, right before the process exits) */
  finish?(outcome: CommandOutcome): Promise<void>;

  displayImportResult(importResult: ImportResult, showConfigs: boolean): Promise<void>;

  displayFileModifications(diff: Array<{ file: string, modification: FileModificationResult }>): Promise<void>

  displayMessage(message: string): Promise<void>

  displayImportWarning(requiresParameters: string[], noParametersRequired: string[]): Promise<void>

  setRawMode(): Promise<void>

  disableRawMode(): Promise<void>

  displayPluginError(error: PluginError): Promise<void>;

  displayApplyComplete(result: ApplyResult): Promise<void>;

  /** Notices of the config that are shown on their own (ex: show: always notices when there are no changes) */
  displayNotices(notices: Notice[]): Promise<void>;
}

export enum ReporterType {
  DEBUG,
  DEFAULT,
  PLAIN,
  JSON
}

export const ReporterFactory = {
  create(type: ReporterType): Reporter {
    switch (type) {
      case ReporterType.DEBUG: {
        return new DebugReporter();
      }

      case ReporterType.PLAIN: {
        return new PlainReporter();
      }

      case ReporterType.JSON: {
        return new JsonReporter();
      }

      default: {
        return new DefaultReporter();
      }
    }
  },
};
