import { SudoRequestData } from '@codifycli/schemas';

import { PluginError } from '../../../src/common/errors.js';
import { ApplyResult } from '../../../src/entities/apply-result.js';
import { type Notice } from '../../../src/notices/notice-evaluator.js';
import { ResourceMissingParameters } from '../../../src/entities/missing-parameter.js';
import { Plan } from '../../../src/entities/plan.js';
import { ResourceConfig } from '../../../src/entities/resource-config.js';
import type { VariablePromptRequest } from '../../../src/variables/variable-resolver.js';
import { ResourceInfo } from '../../../src/entities/resource-info.js';
import { FileModificationResult } from '../../../src/generators/index.js';
import { ImportResult } from '../../../src/orchestrators/import.js';
import type { UninstallCandidate } from '../../../src/orchestrators/uninstall-scan.js';
import { prettyFormatPlan } from '../../../src/ui/plan-pretty-printer.js';
import type { BrowseItem, BrowseRequest } from '../../../src/browse/browser.js';
import type { TemplateCommandApprovalRequest } from '../../../src/templates/template-command-approval.js';
import { PromptType, Reporter } from '../../../src/ui/reporters/reporter.js';
import type { SecretsApprovalRequest } from '../../../src/variables/secrets-approval.js';

export interface MockReporterConfig {
  validatePlan?: (plan: Plan) => Promise<void> | void;
  validateMessage?: (message: string) => Promise<void> | void;
  validateImport?: (result: ImportResult) => Promise<void> | void;
  validateApplyComplete?: (result: ApplyResult) => Promise<void> | void;
  displayNotices?: (notices: Notice[]) => Promise<void> | void;
  promptConfirmation?: () => boolean;
  promptTemplateCommandApproval?: (requests: TemplateCommandApprovalRequest[]) => boolean;
  promptSecretsApproval?: (requests: SecretsApprovalRequest[]) => boolean;
  promptOptions?: (message: string, options: string[]) => number;
  // Not configured: the browser is cancelled (resolves null)
  promptBrowse?: (request: BrowseRequest) => BrowseItem[] | null | Promise<BrowseItem[] | null>;
  promptUserForValues?: (resourceInfo: ResourceInfo[]) => Promise<ResourceConfig[]> | ResourceConfig[];
  promptMissingParameters?: (requests: ResourceMissingParameters[]) => Promise<unknown[][]> | unknown[][];
  promptVariable?: (request: VariablePromptRequest) => Promise<unknown> | unknown;
  promptInput?: (prompt: string, error?: string | undefined) => Promise<string>
  promptInitResultSelection?: (availableTypes: string[]) => Promise<string[]> | string[];
  // Not configured: codify uninstall without targets keeps its error (resolves null)
  promptUninstallScan?: () => boolean | null;
  promptUninstallSelection?: (candidates: UninstallCandidate[]) => Promise<string[]> | string[];
  hide?: () => void;
  displayImportResult?: (importResult: ImportResult, showConfigs: boolean) => Promise<void> | void;
  displayFileModifications?: (diff: { file: string; modification: FileModificationResult; }[]) => void,
  displayImportWarning?: (requiresParameters: string[], noParametersRequired: string[]) => void
  displayInitBanner?: () => void;
  displayProgress?: () => void;
}

export class MockReporter implements Reporter {
  silent = false;
  private config: MockReporterConfig | null;

  constructor(config?: MockReporterConfig) {
    this.config = config ?? null;
  }

  async displayInitBanner(): Promise<void> {
    this.config?.displayInitBanner?.();
  }

  async displayProgress(): Promise<void> {
    this.config?.displayProgress?.();
  }

  async hide(): Promise<void> {
    this.config?.hide?.();
  }

  async promptInitResultSelection(availableTypes: string[]): Promise<string[]> {
    return (await this.config?.promptInitResultSelection?.(availableTypes)) ?? [];
  }

  async promptUninstallScan(): Promise<boolean | null> {
    return this.config?.promptUninstallScan?.() ?? null;
  }

  async promptUninstallSelection(candidates: UninstallCandidate[]): Promise<string[]> {
    return (await this.config?.promptUninstallSelection?.(candidates)) ?? [];
  }

  async promptInput(prompt: string, error?: string | undefined): Promise<string> {
    return (await this.config?.promptInput?.(prompt, error)) ?? '';
  }

  async promptPressKeyToContinue(message?: string | undefined): Promise<void> {}

  async displayImportWarning(requiresParameters: string[], noParametersRequired: string[]): Promise<void> {
    console.log('Display import warning');
    console.log(requiresParameters);
    console.log(noParametersRequired);

    this.config?.displayImportWarning?.(requiresParameters, noParametersRequired);
  }

  async promptVariable(request: VariablePromptRequest): Promise<unknown> {
    if (!this.config?.promptVariable) {
      throw new Error(`MockReporter: promptVariable was called for "${request.name}" but not configured`);
    }

    return this.config.promptVariable(request);
  }

  async promptMissingParameters(requests: ResourceMissingParameters[]): Promise<unknown[][]> {
    if (!this.config?.promptMissingParameters) {
      throw new Error('MockReporter: promptMissingParameters was called but not configured');
    }

    return this.config.promptMissingParameters(requests);
  }

  async promptBrowse(request: BrowseRequest): Promise<BrowseItem[] | null> {
    return (await this.config?.promptBrowse?.(request)) ?? null;
  }

  async promptOptions(message: string, options: string[]): Promise<number> {
    return this.config?.promptOptions?.(message, options) ?? 0;
  }

  async displayFileModifications(diff: { file: string; modification: FileModificationResult; }[]): Promise<void> {
    this.config?.displayFileModifications?.(diff);
  }

  async displayMessage(message: string): Promise<void> {
    console.log(JSON.stringify(message, null, 2));
    await this.config?.validateMessage?.(message);
  }
  
  async displayPlan(plan: Plan): Promise<void> {
    console.log(prettyFormatPlan(plan));
    await this.config?.validatePlan?.(plan);
  }
  
  async promptConfirmation(): Promise<boolean> {
    return this.config?.promptConfirmation?.() ?? true;
  }

  async promptSecretsApproval(requests: SecretsApprovalRequest[]): Promise<boolean> {
    return this.config?.promptSecretsApproval?.(requests) ?? false;
  }

  async promptTemplateCommandApproval(requests: TemplateCommandApprovalRequest[]): Promise<boolean> {
    return this.config?.promptTemplateCommandApproval?.(requests) ?? false;
  }
  
  async promptSudo(pluginName: string, data: SudoRequestData, secureMode: boolean): Promise<string | undefined> {
    return '';
  }

  async promptUserForValues(resourceInfo: ResourceInfo[], promptType: PromptType): Promise<ResourceConfig[]> {
    if (this.config?.promptUserForValues) {
      return this.config.promptUserForValues(resourceInfo);
    }

    return resourceInfo.map((i) => new ResourceConfig({ type: i.type }))
  }

  displayImportResult(importResult: ImportResult, showConfigs: boolean): void {
    this.config?.displayImportResult?.(importResult, showConfigs);
  }

  async displayPluginError(_error: PluginError): Promise<void> {}

  async displayApplyComplete(result: ApplyResult): Promise<void> {
    await this.config?.validateApplyComplete?.(result);
  }

  async displayNotices(notices: Notice[]): Promise<void> {
    await this.config?.displayNotices?.(notices);
  }

  async setRawMode(): Promise<void> {}

  async disableRawMode(): Promise<void> {}
}
