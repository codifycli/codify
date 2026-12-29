import type { RunError, RunNotice, RunPlan, RunPlanResource, RunResult, RunValueField, RunVariableField } from '@codifycli/schemas';

import { stripVTControlCharacters } from 'node:util';

import type { ApplyResult } from '../entities/apply-result.js';
import type { MissingParameterPrompt } from '../entities/missing-parameter.js';
import type { Notice } from '../notices/notice-evaluator.js';
import type { VariableFormField } from '../variables/variable-resolver.js';

import { CodifyError, PluginError } from '../common/errors.js';
import { type Plan, ResourcePlan } from '../entities/plan.js';
import { targetLabel } from '../targets/target.js';
import { parameterLabel } from '../ui/parameter-label.js';
import { alreadyInstalledOf, requiredByOf, resolvedForOf } from '../ui/required-by.js';

/** What a sensitive value is replaced with in the config shown with a form */
export const SENSITIVE_MASK = '********';

/** The plan as the page shows it. Resources that don't change are left out, like in the terminal. */
export function toRunPlan(plan: Plan): RunPlan {
  return {
    alreadyInstalled: alreadyInstalledOf(plan),
    notices: plan.notices.map((notice) => toRunNotice(notice)),
    resources: plan.filterNoopResources().resources.map((resource) => ({
      ...toRunPlanResource(resource),
      requiredBy: requiredByOf(plan, resource),
      resolvedFor: resolvedForOf(plan, resource),
    })),
    warnings: plan.warnings.map((warning) => stripVTControlCharacters(warning)),
  };
}

export function toRunPlanResource(resource: ResourcePlan): RunPlanResource {
  return {
    id: resource.id,
    key: resource.key,
    name: resource.resourceName,
    operation: resource.operation,
    parameters: resource.parameters.map((parameter) => ({
      isSensitive: Boolean(parameter.isSensitive),
      label: parameterLabel(parameter.name),
      name: parameter.name,
      newValue: parameter.isSensitive ? null : parameter.newValue ?? null,
      operation: parameter.operation,
      previousValue: parameter.isSensitive ? null : parameter.previousValue ?? null,
    })),
    requiredBy: [],
    resolvedFor: [],
    ...(resource.target && { target: targetLabel(resource.target) }),
    type: resource.resourceType,
  };
}

export function toRunNotice({ level, message, template, title }: Notice): RunNotice {
  return { level, message, template, title };
}

/** `failedKeys`: the keys of the resources that failed, in the order of `result.errors` (errors only name the type) */
export function toRunResult(result: ApplyResult, plan?: Plan, failedKeys: string[] = []): RunResult {
  let failed = 0;
  const entries = result.entries.map((entry) => {
    const id = entry.status === 'failed' ? failedKeys[failed++] ?? entry.id : entry.id;
    // Failed and skipped entries have no operation of their own: the plan says what they would have done
    const operation = entry.status === 'success' ? entry.operation : plan?.getResourcePlan(id)?.operation ?? entry.operation;
    return { durationMs: entry.durationMs, id, operation, status: entry.status };
  });

  return {
    durationMs: result.durationMs,
    entries,
    errors: result.errors.map((error, idx) => ({ ...toRunError(error), resource: failedKeys[idx] ?? error.resourceType })),
    notes: result.notes.map(({ message, resourceType }) => ({ message, resourceType })),
    notices: result.notices.map((notice) => toRunNotice(notice)),
  };
}

export function toRunError(error: unknown): RunError {
  if (error instanceof PluginError) {
    const { data, errorType } = error.errorData;
    const plan = errorType === 'apply_validation' ? (data as { plan?: ConstructorParameters<typeof ResourcePlan>[0] } | undefined)?.plan : undefined;
    return {
      errorType,
      logs: error.logs,
      message: stripVTControlCharacters(error.message),
      pluginName: error.pluginName,
      ...(plan && { remaining: toRunPlanResource(new ResourcePlan(plan)) }),
      resource: error.resourceType,
    };
  }

  const message = error instanceof CodifyError ? error.formattedMessage() : (error instanceof Error ? error.message : String(error));
  return {
    errorType: error instanceof Error ? error.name : 'unknown',
    logs: [],
    message: stripVTControlCharacters(message),
  };
}

export function toRunVariableField(field: VariableFormField): RunVariableField {
  const { default: defaultValue, description, label, name, options, remembered, scope, sensitive, valueType } = field;
  return {
    ...(sensitive ? {} : { default: defaultValue, remembered }),
    description,
    hasDefault: defaultValue !== undefined,
    label,
    name,
    options,
    scope,
    sensitive,
    valueType,
  };
}

export function toRunValueField(id: string, parameter: MissingParameterPrompt): RunValueField {
  return {
    default: parameter.sensitive ? undefined : parameter.default,
    description: parameter.description,
    enum: parameter.enum,
    form: parameter.form,
    hasSuggestions: parameter.completions !== undefined,
    id,
    itemsType: parameter.itemsType,
    label: parameter.label,
    more: Boolean(parameter.more),
    required: parameter.reason !== 'optional',
    rules: parameter.rules,
    sensitive: parameter.sensitive,
    type: parameter.type,
  };
}

/** The values a resource already has, with the sensitive ones masked */
export function maskSensitive(parameters: Record<string, unknown>, sensitive: Iterable<string>): Record<string, unknown> {
  const names = new Set(sensitive);
  return Object.fromEntries(Object.entries(parameters)
    .map(([name, value]) => [name, names.has('*') || names.has(name) ? SENSITIVE_MASK : value]));
}
