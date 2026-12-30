import { CommandRequestData } from '@codifycli/schemas';

import { PluginError } from '../../common/errors.js';
import { ApplyResult } from '../../entities/apply-result.js';
import { type Notice } from '../../notices/notice-evaluator.js';
import { ResourceMissingParameters } from '../../entities/missing-parameter.js';
import { Plan } from '../../entities/plan.js';
import { ResourceConfig } from '../../entities/resource-config.js';
import { ImportResult } from '../../orchestrators/import.js';
import { formatRequiredBy, requiredByOf, resolvedForOf } from '../required-by.js';
import { Reporter } from './reporter.js';
import type { TemplateCommandApprovalRequest } from '../../templates/template-command-approval.js';
import type { SecretsApprovalRequest } from '../../variables/secrets-approval.js';
import type { VariablePromptRequest } from '../../variables/variable-resolver.js';
import { VariableResolver } from '../../variables/variable-resolver.js';
import { SecretRedactor } from '../../utils/secret-redactor.js';

export class JsonReporter implements Reporter {
  silent = false;

  async displayPlan(plan: Plan): Promise<void> {
    console.log(stringifyRedacted(plan.resources.map((r) => {
      const requiredBy = requiredByOf(plan, r);
      const resolvedFor = resolvedForOf(plan, r);
      return {
        ...r.raw,
        ...(r.target && { target: r.target }),
        ...(requiredBy.length > 0 ? { requiredBy } : {}),
        ...(resolvedFor.length > 0 ? { resolvedFor } : {}),
      };
    }), null, 2));
  }

  promptPressKeyToContinue(message?: string): Promise<void> {
    throw new Error(`Press key to continue is not supported by the JsonReporter. 

 ${message}`)
  }

  async displayInitBanner(_skipConfirmation?: boolean): Promise<void> {
  }

  async displayProgress(): Promise<void> {
  }

  async hide(): Promise<void> {
  }

  async promptInitResultSelection(availableTypes: string[]): Promise<string[]> {
    return availableTypes;
  }

  async promptInput(prompt: string): Promise<string> {
    throw new Error(`Json reporter error: user input is required for prompt: ${prompt}. The Json reporter doesn't support user input. Make sure to have parameters preconfigured`);
  }

  async promptConfirmation(): Promise<boolean> {
    return true;
  }

  async promptSecretsApproval(requests: SecretsApprovalRequest[]): Promise<boolean> {
    throw new Error(`Json reporter error: this config uses saved secrets (${requests.map((r) => r.key).join(', ')}). Secrets are never approved automatically. Review them and re-run with --auto-approve-all to allow them.`);
  }

  async promptTemplateCommandApproval(requests: TemplateCommandApprovalRequest[]): Promise<boolean> {
    throw new Error(`Json reporter error: templates want to run commands or make changes that need approval (${requests.map((r) => r.resourceId).join(', ')}). These are never approved automatically. Review them and re-run with --auto-approve-all to allow them.`);
  }

  async promptOptions(): Promise<number> {
    throw new Error('Json reporter error: this reporter does not support prompting options. Use another reporter.')
  }

  async promptSudo(pluginName: string, data: CommandRequestData): Promise<string | undefined> {
    throw new Error(`Json reporter error: sudo required for command: ${data.command}. Make sure to preconfigure the sudo password for the Json reporter using --sudoPassword`);
  }

  async promptUserForValues(): Promise<ResourceConfig[]> {
    throw new Error('Json reporter error: cannot prompt user for values while using Json reporter. Use a different reporter.');
  }

  async promptMissingParameters(requests: ResourceMissingParameters[]): Promise<unknown[][]> {
    const missing = requests.flatMap(({ resource, parameters }) => parameters.map((p) =>
      `${resource.id}.${p.label}${resource.requiredBy.length > 0 ? ` (${formatRequiredBy(resource.requiredBy)})` : ''}`));
    throw new Error(`Json reporter error: the following values are missing from the config and cannot be prompted while using the Json reporter: ${stringifyRedacted(missing)}`);
  }

  // Variables with a default use it. The others must be passed with --var
  async promptVariable(request: VariablePromptRequest): Promise<unknown> {
    if (request.default !== undefined && !request.error) {
      return undefined;
    }

    const name = VariableResolver.qualifiedName(request.scope, request.name);
    throw new Error(`Json reporter error: the variable "${name}" needs a value${request.error ? ` (${request.error})` : ''} and cannot be prompted while using the Json reporter. Pass it with --var ${name}=<value>`);
  }

  async displayImportResult(importResult: ImportResult): Promise<void> {
    console.log(stringifyRedacted(importResult.result.map((r) => r.raw)));
  }

  async displayFileModifications(): Promise<void> {
  }

  async displayMessage(): Promise<void> {
  }

  async displayImportWarning(): Promise<void> {
  }

  async setRawMode(): Promise<void> {
    throw new Error('Json reporter error: setRawMode is not supported. Raw stdin mode requires interactive terminal access.');
  }

  async disableRawMode(): Promise<void> {
    throw new Error('Json reporter error: disableRawMode is not supported. Raw stdin mode requires interactive terminal access.');
  }

  async displayPluginError(error: PluginError): Promise<void> {
    console.log(stringifyRedacted({
      errorType: error.errorData.errorType,
      message: error.message,
      pluginName: error.pluginName,
      resourceType: error.resourceType,
      data: error.errorData.data,
      logs: error.logs,
    }, null, 2));
  }

  async displayApplyComplete(result: ApplyResult): Promise<void> {
    console.log(stringifyRedacted({
      success: !result.isPartialFailure(),
      entries: result.entries.map((e) => ({
        id: e.id,
        ...(e.target && { target: e.target }),
        operation: e.operation,
        status: e.status,
        durationMs: e.durationMs,
      })),
      errors: result.errors.map((error) => ({
        errorType: error.errorData.errorType,
        message: error.message,
        pluginName: error.pluginName,
        resourceType: error.resourceType,
        data: error.errorData.data,
        logs: error.logs,
      })),
      notes: result.notes,
      notices: result.notices,
      durationMs: result.durationMs,
    }, null, 2));
  }

  async displayNotices(notices: Notice[]): Promise<void> {
    console.log(JSON.stringify({ notices }, null, 2));
  }
}

/** JSON.stringify with the values of secrets masked */
function stringifyRedacted(value: unknown, replacer?: null, space?: number): string {
  return JSON.stringify(SecretRedactor.redactValue(value), replacer, space);
}
