import * as os from 'node:os';
import { stripVTControlCharacters } from 'node:util';

import type { PluginError } from '../common/errors.js';
import type { Plan } from '../entities/plan.js';

import { prettyFormatResourcePlan } from '../ui/plan-pretty-printer.js';

export type DiagnoseOperation = 'apply' | 'destroy';

/** Lines of output sent per failed resource (PluginError.logs keeps up to 30) */
const MAX_LOG_LINES = 30;
/** Failed resources described in full; the others are only named */
const MAX_FAILURES = 5;
const PLAN_COLUMNS = 100;

/**
 * The first message of a diagnosis: what was run, which resources failed, their errors and the last lines of output.
 * Values are already masked (PluginError redacts secrets, the plan hides sensitive parameters).
 */
export function buildDiagnoseMessage(args: {
  errors: PluginError[];
  operation: DiagnoseOperation;
  plan?: Plan;
  platform?: string;
}): string {
  const { errors, operation, plan } = args;
  const platform = args.platform ?? describePlatform();

  const lines = [
    `My \`codify ${operation}\` failed for ${errors.length === 1 ? '1 resource' : `${errors.length} resources`}. ` +
      'Diagnose what went wrong and how to fix it.',
    '',
    `Platform: ${platform}`,
  ];

  for (const error of errors.slice(0, MAX_FAILURES)) {
    lines.push('', `## ${error.resourceType} (plugin ${error.pluginName})`);

    const resourcePlan = plan?.getResourcePlan(error.resourceType);
    if (resourcePlan) {
      lines.push(`Operation: ${resourcePlan.operation}`);
      const parameters = clean(prettyFormatResourcePlan(resourcePlan, PLAN_COLUMNS));
      if (parameters) lines.push('Parameters:', fence(parameters));
    }

    lines.push(`Error (${error.errorData.errorType}):`, fence(clean(error.message)));

    const logs = error.logs.slice(-MAX_LOG_LINES).map((line) => clean(line)).join('\n').trim();
    if (logs) lines.push('Last lines of output:', fence(logs));
  }

  const rest = errors.slice(MAX_FAILURES);
  if (rest.length > 0) {
    lines.push('', `Also failed: ${rest.map((e) => e.resourceType).join(', ')}`);
  }

  return lines.join('\n');
}

/** What the chat shows for the first message instead of the whole context */
export function diagnoseSummary(errors: PluginError[], operation: DiagnoseOperation): string {
  const names = errors.map((e) => e.resourceType);
  const shown = names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ');
  return `Diagnose the failed ${operation}: ${shown}`;
}

function describePlatform(): string {
  return `${os.type()} ${os.release()} (${os.arch()})`;
}

function clean(text: string): string {
  return stripVTControlCharacters(text).replaceAll('\r', '');
}

function fence(text: string): string {
  // A fence longer than any run of backticks in the text, so the text can't close it
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const marks = '`'.repeat(longest + 1);
  return `${marks}\n${text}\n${marks}`;
}
