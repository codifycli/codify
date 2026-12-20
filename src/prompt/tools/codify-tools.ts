import { ResourceOperation } from '@codifycli/schemas';
import { stripVTControlCharacters as stripAnsi } from 'node:util';

import { ResourceMissingParameters } from '../../entities/missing-parameter.js';
import { Plan } from '../../entities/plan.js';
import { type Notice } from '../../notices/notice-evaluator.js';
import { ApplyOrchestrator } from '../../orchestrators/apply.js';
import { PlanOrchestrator } from '../../orchestrators/plan.js';
import { applyEntryLabel } from '../../ui/apply-result-formatter.js';
import { prettyFormatResourcePlan } from '../../ui/plan-pretty-printer.js';
import { alreadyInstalledOf, formatRequiredBy, requiredByOf, resolvedForOf } from '../../ui/required-by.js';
import { Reporter } from '../../ui/reporters/reporter.js';
import { StubReporter } from '../../ui/reporters/stub-reporter.js';
import { formatDuration } from '../../utils/duration.js';
import { SessionStore } from '../session-store.js';

export interface PlannedResource {
  id: string;
  // Where it is applied on Windows: windows, wsl or wsl:<distro>. Not set on macOS and Linux.
  target?: string;
  operation: string;
  details: string;
  // Set when the CLI added the resource because these resources require it (ex: homebrew for cursor)
  requiredBy?: string[];
  // Set when a virtual resource (ex: node) resolved to this resource, with why (ex: fnm is installed)
  resolvedFor?: Array<{ id: string; reason?: string }>;
}

export interface CodifyPlanResult {
  status: 'changes' | 'error' | 'no-changes';
  configPath: string;
  resources?: PlannedResource[];
  // Notices of the config shown with the plan (warnings about what to do or not to do)
  notices?: Notice[];
  // Virtual resources (ex: node) that need nothing: what is already installed
  alreadyInstalled?: Array<{ by: string; id: string; item: string }>;
  error?: string;
}

export interface CodifyApplyResult {
  status: 'applied' | 'declined' | 'error' | 'no-changes';
  configPath: string;
  resources?: Array<{ error?: string; id: string; logs?: string; result: string; target?: string; }>;
  // Notices of the config for the user (ex: how to get started). Shown in the card; worth repeating in the answer.
  notices?: Notice[];
  error?: string;
}

/**
 * Plans for the agent's own checks run without UI: anything that would need the user (missing required values)
 * fails and is reported back to the agent to fix.
 */
class NonInteractiveReporter extends StubReporter {
  async promptMissingParameters(requests: ResourceMissingParameters[]): Promise<unknown[][]> {
    const missing = requests.map((r) => `${r.resource.id}${r.resource.requiredBy.length > 0 ? ` (added automatically, ${formatRequiredBy(r.resource.requiredBy)})` : ''}: ${r.parameters.map((p) => p.label).join(', ')}`);
    throw new Error(`The config is missing required values (${missing.join('; ')}). Fill them in or ask the user.`);
  }
}

export async function codifyPlanTool(args: { config: string }, options: { threadId: string }): Promise<CodifyPlanResult> {
  const configPath = await SessionStore.writeConfig(options.threadId, args.config);

  let pluginManager;
  try {
    const result = await PlanOrchestrator.run({ path: configPath, noProgress: true, allowSavedValues: false }, new NonInteractiveReporter());
    pluginManager = result.pluginManager;

    const resources = summarizePlan(result.plan);
    const notices = result.plan.notices.length > 0 ? { notices: result.plan.notices } : {};
    const installed = alreadyInstalledOf(result.plan);
    const alreadyInstalled = installed.length > 0 ? { alreadyInstalled: installed } : {};
    return resources.length === 0
      ? { status: 'no-changes', configPath, ...notices, ...alreadyInstalled }
      : { status: 'changes', configPath, resources, ...notices, ...alreadyInstalled };
  } catch (error) {
    return { status: 'error', configPath, error: errorMessage(error) };
  } finally {
    pluginManager?.dispose();
  }
}

export async function codifyApplyTool(
  args: { config: string },
  options: { reporter: Reporter; threadId: string },
): Promise<CodifyApplyResult> {
  const configPath = await SessionStore.writeConfig(options.threadId, args.config);

  let outcome;
  try {
    outcome = await ApplyOrchestrator.run({ path: configPath, allowSavedValues: false }, options.reporter);
  } catch (error) {
    await options.reporter.hide();
    return { status: 'error', configPath, error: errorMessage(error) };
  }

  try {
    if (outcome.status === 'no-changes') {
      return { status: 'no-changes', configPath, ...(outcome.notices.length > 0 ? { notices: outcome.notices } : {}) };
    }

    if (outcome.status !== 'applied') {
      return { status: outcome.status, configPath };
    }

    return {
      status: 'applied',
      configPath,
      resources: outcome.result.entries.map((entry) => ({
        id: entry.id,
        ...(entry.target && { target: entry.target }),
        result: applyEntryLabel(entry),
        ...(entry.durationMs === undefined ? {} : { duration: formatDuration(entry.durationMs) }),
        ...(entry.error ? { error: errorMessage(entry.error) } : {}),
        ...(entry.error?.logs.length ? { logs: errorMessage(entry.error.logs.join('\n')) } : {}),
      })),
      ...(outcome.result.notices.length > 0 ? { notices: outcome.result.notices } : {}),
    };
  } finally {
    outcome.pluginManager.dispose();
    await options.reporter.hide();
  }
}

function summarizePlan(plan: Plan): PlannedResource[] {
  return plan.resources
    .filter((r) => r.operation !== ResourceOperation.NOOP)
    .map((r) => {
      const requiredBy = requiredByOf(plan, r);
      const resolvedFor = resolvedForOf(plan, r);
      return {
        id: r.id,
        ...(r.target && { target: r.target }),
        operation: r.operation,
        details: stripAnsi(prettyFormatResourcePlan(r)),
        ...(requiredBy.length > 0 ? { requiredBy } : {}),
        ...(resolvedFor.length > 0 ? { resolvedFor } : {}),
      };
    });
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return stripAnsi(message).slice(0, 4000);
}
