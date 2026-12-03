import type { ApplyResult } from '../entities/apply-result.js';
import type { Plan } from '../entities/plan.js';
import type { PluginManager } from '../plugins/plugin-manager.js';

import { CodifySourceType } from '../parser/entities.js';
import { telemetry } from './telemetry.js';

export type CommandOutcome = 'cancelled' | 'failed' | 'no_changes' | 'success';

// Shown instead of the type names of plugins that aren't the official one (they could reveal private tooling)
const CUSTOM_TYPE = 'custom';

const SOURCE_KINDS: Record<CodifySourceType, string> = {
  [CodifySourceType.LOCAL]: 'file',
  [CodifySourceType.REMOTE]: 'cloud',
  [CodifySourceType.RESOURCES]: 'resources',
  [CodifySourceType.TEMPLATE]: 'template',
};

// Errors that mean the user said no, not that something broke
const DECLINED_ERRORS = new Set(['SecretsDeclinedError', 'TemplateCommandsDeclinedError']);

type RunInfo = {
  failedResourceTypes: Set<string>;
  operationCounts: Record<string, number>;
  pluginVersion?: string;
  resourceCounts: Record<string, number>;
  sourceKind?: string;
}

/**
 * What the current command did, collected by the orchestrators and sent with `command_completed`. Only resource type
 * names (official plugin only), counts and error categories: never names, parameters or messages.
 */
export const RunStats = {
  info: emptyInfo(),

  reset(): void {
    this.info = emptyInfo();
  },

  /** Called by the PlanOrchestrator once the plan is computed */
  recordPlan(plan: Plan, pluginManager: PluginManager, sourceType?: CodifySourceType): void {
    const info = emptyInfo();
    info.sourceKind = sourceType ? SOURCE_KINDS[sourceType] : undefined;
    info.pluginVersion = pluginManager.getPluginVersion(plan.resources[0]?.resourceType ?? '') ?? undefined;

    for (const resource of plan.resources) {
      const type = safeType(resource.resourceType, pluginManager);
      info.resourceCounts[type] = (info.resourceCounts[type] ?? 0) + 1;
      info.operationCounts[resource.operation] = (info.operationCounts[resource.operation] ?? 0) + 1;
    }

    this.info = info;
  },

  /** Called after an apply (or destroy): one `resource_outcome` event per resource that was applied */
  recordApplyResult(plan: Plan, result: ApplyResult, pluginManager: PluginManager): void {
    for (const entry of result.entries) {
      const resourceType = entry.error?.resourceType ?? plan.getResourcePlan(entry.id)?.resourceType ?? entry.id.split('.', 1)[0];
      const type = safeType(resourceType, pluginManager);
      if (entry.status === 'failed') {
        this.info.failedResourceTypes.add(type);
      }

      telemetry.track('resource_outcome', {
        error_type: entry.error?.errorData?.errorType ?? null,
        operation: entry.status === 'success' ? entry.operation : (plan.getResourcePlan(entry.id)?.operation ?? null),
        plugin_version: pluginManager.getPluginVersion(resourceType) ?? null,
        resource_type: type,
        status: entry.status,
      });
    }
  },

  /** Queues `command_completed` with what was collected for the command */
  commandCompleted(outcome: CommandOutcome, options: { durationMs: number; error?: unknown; flagsUsed: string[] }): void {
    const { error } = options;
    const errorClass = error === undefined ? null : errorClassOf(error);
    const resourceCount = Object.values(this.info.resourceCounts).reduce((sum, n) => sum + n, 0);

    telemetry.track('command_completed', {
      duration_ms: Math.round(options.durationMs),
      error_class: errorClass,
      error_type: errorTypeOf(error),
      failed_resource_types: [...this.info.failedResourceTypes],
      flags_used: options.flagsUsed,
      operation_counts: this.info.operationCounts,
      outcome: errorClass && DECLINED_ERRORS.has(errorClass) ? 'cancelled' : outcome,
      plugin_version: this.info.pluginVersion ?? null,
      resource_count: resourceCount,
      resource_counts: this.info.resourceCounts,
      source_kind: this.info.sourceKind ?? null,
    });
  },
};

function emptyInfo(): RunInfo {
  return { failedResourceTypes: new Set(), operationCounts: {}, resourceCounts: {} };
}

function safeType(type: string, pluginManager: PluginManager): string {
  return pluginManager.isOfficialResourceType(type) ? type : CUSTOM_TYPE;
}

/**
 * The error's class name. Codify errors set `name` explicitly (class names don't survive minification). Anything that
 * doesn't look like a class name is reported as `Error`: the name must never carry a message.
 */
export function errorClassOf(error: unknown): string {
  const name = error instanceof Error ? error.name : undefined;
  return name && /^[A-Za-z]{1,40}$/.test(name) ? name : 'Error';
}

/** `PluginErrorData.errorType` of plugin errors (ex: apply_validation, sudo_error) */
function errorTypeOf(error: unknown): null | string {
  const type = (error as undefined | { errorData?: { errorType?: unknown } })?.errorData?.errorType;
  return typeof type === 'string' && /^[a-z_]{1,40}$/.test(type) ? type : null;
}

/**
 * Names of the flags passed on the command line, never their values. Only names the command declares are kept, so a
 * value can't be mistaken for a flag.
 */
export function flagNamesFromArgv(argv: string[], flags: Record<string, { char?: string; type?: string }>): string[] {
  const byChar = new Map(Object.entries(flags).filter(([, f]) => f.char).map(([name, f]) => [f.char!, name]));
  const names = new Set<string>();

  for (const arg of argv) {
    if (arg === '--') break;
    if (arg.startsWith('--')) {
      const name = arg.slice(2).split('=', 1)[0];
      if (name in flags) names.add(name);
    } else if (arg.startsWith('-') && arg.length > 1) {
      for (const char of arg.slice(1)) {
        const name = byChar.get(char);
        if (!name) break;
        names.add(name);
        // -S<password>: the rest is the value of the flag
        if (flags[name].type !== 'boolean') break;
      }
    }
  }

  return [...names].sort();
}
